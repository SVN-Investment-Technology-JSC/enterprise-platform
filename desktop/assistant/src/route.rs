//! Định tuyến thông báo → nơi xử lý NGAY TRONG TRỢ LÝ (hợp đồng mục 6 "Mọi thông báo xử lý trong trợ lý"). Thuần, kiểm thử được.
//!
//! Đường dẫn của thông báo (đã chuẩn hoá ở máy chủ bằng `notificationDeepLink`) được chia ba:
//! - `Chat`: `/dashboard#chat/...` → tab chat đúng đoạn (cả chuông nhắc việc chat);
//! - `Page`: trang xử lý nhúng trong khung (WebView "trang xử lý"):
//!   - hồ sơ quy trình → `/modules/procedure/desktop/xu-ly/<id>?embed=1` (trang riêng, mục 5f);
//!   - công việc → `/modules/workspace/desktop/cong-viec/<id>?embed=1` (trang riêng, mục 5k; mở được cả khi thông báo không mang dự án);
//!   - liên kết Kho NAS `/modules/shared/nas?share=…&path=…` → Explorer của cửa sổ "Tài liệu" (xem `nas_target`; trang web Kho NAS chỉ là dự phòng);
//!   - mọi trang khác của phân hệ, lịch, báo cáo, ứng dụng → ĐÚNG trang của web thêm `desktop=1` (trang tự mở bản ghi theo `?`/`#` như trên web, khung
//!     trang ở chế độ nhúng: không thanh bên/nút chat nổi);
//! - `Meeting`: link họp `/meet/<mã>` → cửa sổ họp riêng của trợ lý (mục 5n);
//! - `Browser`: còn lại (đăng nhập, trang lạ, đường dẫn quá dài) → trình duyệt như cũ.
//!
//! Danh sách trang nhúng được: phải khớp `safeDesktopNext` của máy chủ (`packages/platform/identity/src/lib/desktop-devices.ts`).

use crate::chat::{self, case_from_link, case_path, case_web_link, detail_path, target_from_link, valid_thread_id, ChatTarget, Navigation, CASE_PREFIX, DETAIL_PREFIX};

/// Giới hạn độ dài `next` của phiên web (máy chủ: 300).
pub const MAX_PAGE_PATH: usize = 300;
/// Trang mở liên kết Kho NAS của web (`/modules/shared/nas?share=<thư mục chia sẻ>&path=<đường dẫn>`; khớp `SHARED_NAS_LINK_PATH`).
pub const NAS_LINK_PATH: &str = "/modules/shared/nas";
/// Liên kết Kho NAS mang tên thư mục, tệp tiếng Việt đã mã hoá % nên dài hơn hẳn các trang khác; trần riêng (máy chủ: 1500 cho `next`).
pub const MAX_NAS_PAGE_PATH: usize = 1200;

/// Có phải liên kết Kho NAS (`/modules/shared/nas?share=…`, truy vấn/neo tuỳ ý) không. Chỉ nhận dạng, không kiểm quyền (máy chủ kiểm khi mở).
pub fn is_nas_link(link: &str) -> bool {
    let before = link.split('#').next().unwrap_or(link);
    let (path, query) = before.split_once('?').unwrap_or((before, ""));
    path.trim_end_matches('/') == NAS_LINK_PATH && query.split('&').any(|part| part.starts_with("share=") && part.len() > "share=".len())
}

/// Độ dài tối đa của đường dẫn trang nhúng: liên kết Kho NAS dài hơn các trang khác.
fn page_limit(link: &str) -> usize {
    if is_nas_link(link) {
        MAX_NAS_PAGE_PATH
    } else {
        MAX_PAGE_PATH
    }
}
/// Đích của một liên kết Kho NAS đã giải mã: thư mục chia sẻ và đường dẫn trong đó ("" là gốc). Dữ liệu từ liên kết (KHÔNG tin cậy) nên đã kiểm theo đúng luật
/// của web (`normalizeNasLinkPath`, `validNasShareName` của `@enterprise-platform/contracts-shared`): không `..`/`.`, không `\`, không ký tự điều khiển hay
/// U+FFFD, đoạn tối đa 255, đường dẫn tối đa 4000. Explorer của cửa sổ Tài liệu nhận đúng cặp này (tin `nas-open`) rồi hỏi máy chủ (quyền do máy chủ kiểm).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NasTarget {
    pub share: String,
    pub path: String,
}

const MAX_NAS_SEGMENT: usize = 255;
const MAX_NAS_PATH: usize = 4000;

/// Giải mã một giá trị truy vấn như `URLSearchParams` của web: `+` là dấu cách, `%xx` là UTF-8.
fn query_decode(raw: &str) -> Option<String> {
    chat::percent_decode(&raw.replace('+', " "))
}

fn nas_text_ok(text: &str) -> bool {
    !text.chars().any(|c| c.is_control() || c == '\u{fffd}' || c == '\\')
}

/// Đích Kho NAS của một liên kết `/modules/shared/nas?share=…&path=…` (truy vấn khác như `desktop=1`, neo `#…` được bỏ qua); `None` nếu không phải liên kết
/// Kho NAS, có dấu `web=1` (đường dự phòng: trang web), hoặc dữ liệu sai dạng (mã hoá hỏng, `..`, ký tự lạ, quá dài).
pub fn nas_target(link: &str) -> Option<NasTarget> {
    if !is_nas_link(link) {
        return None;
    }
    let before = link.split('#').next().unwrap_or(link);
    let query = before.split_once('?')?.1;
    let (mut share, mut path) = (None, None);
    for part in query.split('&') {
        let (key, value) = part.split_once('=').unwrap_or((part, ""));
        match key {
            // Dấu "mở trang web Kho NAS" (nút dự phòng của Explorer): không vào Explorer nữa, mở trang web nhúng, tránh vòng lặp.
            "web" if value == "1" => return None,
            "share" if share.is_none() => share = Some(query_decode(value)?),
            "path" if path.is_none() => path = Some(query_decode(value)?),
            _ => {}
        }
    }
    let share = share.filter(|s| !s.is_empty() && s.chars().count() <= MAX_NAS_SEGMENT && nas_text_ok(s) && !s.contains('/') && s != "." && s != "..")?;
    let path = path.unwrap_or_default();
    if path.chars().count() > MAX_NAS_PATH || !nas_text_ok(&path) {
        return None;
    }
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/').filter(|s| !s.is_empty()) {
        if segment == "." || segment == ".." || segment.chars().count() > MAX_NAS_SEGMENT {
            return None;
        }
        segments.push(segment);
    }
    Some(NasTarget { share, path: segments.join("/") })
}

/// Dấu của trang web mở ở chế độ nhúng (máy chủ chỉ nhận trang phân hệ làm `next` khi có dấu này).
pub const EMBED_PARAM: &str = "desktop=1";

/// Nơi xử lý một thông báo/liên kết ERP.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoticeRoute {
    /// Tab chat, đúng đoạn.
    Chat(ChatTarget),
    /// Trang xử lý trong khung: `next` của phiên web (đường dẫn tương đối, đã kiểm).
    Page(String),
    /// Link họp `/meet/<mã>` (mã chuẩn): cửa sổ họp riêng của trợ lý (mục 5n).
    Meeting(String),
    /// Mở bằng trình duyệt.
    Browser,
}

/// Đoạn đường dẫn hợp lệ của trang phân hệ (không `.`/`..`, không ký tự lạ).
fn valid_segment(segment: &str) -> bool {
    let mut chars = segment.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric() || "_~-".contains(c))
        && segment.chars().all(|c| c.is_ascii_alphanumeric() || "._~-".contains(c))
}

/// Liên kết của một thông báo Mail (`/mail`, có thể kèm `?account=&folder=&uid=`).
pub fn is_mail_link(link: &str) -> bool {
    let path = link.split(['?', '#']).next().unwrap_or("").trim_end_matches('/');
    path == "/mail"
}

/// Đường dẫn (không truy vấn) của trang vẽ được ở chế độ nhúng: `/modules/<phân hệ>[/...]`, `/calendar`, `/reports`, `/mail`, `/customers`, `/applications`.
pub fn is_embeddable_path(path: &str) -> bool {
    let path = path.trim_end_matches('/');
    if path == "/calendar" || path == "/reports" || path == "/mail" || path == "/customers" || path == "/applications" {
        return true;
    }
    let Some(rest) = path.strip_prefix("/modules/") else { return false };
    let mut segments = rest.split('/');
    let Some(module) = segments.next() else { return false };
    let module_ok = matches!(module.chars().next(), Some(c) if c.is_ascii_lowercase())
        && module.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    module_ok && segments.all(valid_segment)
}

/// Phần truy vấn/neo không có ký tự nguy hiểm (điều khiển, khoảng trắng, `\`, `//`).
fn clean_tail(text: &str) -> bool {
    !text.contains("//") && !text.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
}

/// Thêm `desktop=1` vào truy vấn (trước `#`). `None` nếu không phải trang nhúng được hoặc quá dài.
pub fn embed_path(link: &str) -> Option<String> {
    let (before, hash) = match link.split_once('#') {
        Some((before, hash)) => (before, Some(hash)),
        None => (link, None),
    };
    let (path, query) = before.split_once('?').unwrap_or((before, ""));
    if !is_embeddable_path(path) || !clean_tail(query) || !hash.map_or(true, clean_tail) {
        return None;
    }
    let mut params: Vec<&str> = query.split('&').filter(|p| !p.is_empty() && *p != EMBED_PARAM).collect();
    params.push(EMBED_PARAM);
    let mut out = format!("{path}?{}", params.join("&"));
    if let Some(hash) = hash {
        out.push('#');
        out.push_str(hash);
    }
    (out.len() <= page_limit(&out)).then_some(out)
}

/// Công việc mà liên kết Dự án & Công việc chỉ tới (`#projects/work-item/<id>`, `#my-work/work-item/<id>`).
pub fn work_item_from_link(link: &str) -> Option<String> {
    let (path, hash) = link.split_once('#')?;
    if path.split('?').next()?.trim_end_matches('/') != "/modules/workspace" {
        return None;
    }
    let id = hash.strip_prefix("projects/work-item/").or_else(|| hash.strip_prefix("my-work/work-item/"))?;
    let id = id.split(['/', '?', '&']).next()?;
    valid_thread_id(id).then(|| id.to_owned())
}

/// Nơi xử lý của đường dẫn một THÔNG BÁO: công việc mở trang chi tiết công việc riêng (mở được cả khi thông báo không mang dự án).
pub fn route(link: &str) -> NoticeRoute {
    route_with(link, true)
}

/// Nơi xử lý của liên kết người dùng bấm trong một trang (`open-external`): liên kết công việc mở ĐÚNG trang dự án của web (nút "Mở trong
/// trang dự án" của trang chi tiết công việc muốn thấy cả dự án, không mở lại chính trang chi tiết).
pub fn route_link(link: &str) -> NoticeRoute {
    route_with(link, false)
}

fn route_with(link: &str, work_detail: bool) -> NoticeRoute {
    let link = link.trim();
    if !link.starts_with('/') || link.starts_with("//") {
        return NoticeRoute::Browser;
    }
    if let Some(code) = crate::meeting::code_from_path(link) {
        return NoticeRoute::Meeting(code);
    }
    if let Some(target) = target_from_link(link) {
        return NoticeRoute::Chat(target);
    }
    if let Some(instance) = case_from_link(link) {
        return NoticeRoute::Page(case_path(&instance));
    }
    if let Some(work_item) = work_item_from_link(link).filter(|_| work_detail) {
        return NoticeRoute::Page(detail_path(&work_item));
    }
    // Trang của trợ lý (trang chat, trang xử lý riêng) nhận nguyên dạng.
    if chat::is_assistant_page(link) && !link.starts_with("/desktop/chat") {
        return NoticeRoute::Page(link.to_owned());
    }
    match embed_path(link) {
        Some(path) => NoticeRoute::Page(path),
        None => NoticeRoute::Browser,
    }
}

/// Liên kết tuyệt đối cùng gốc ERP → đường dẫn tương đối (để định tuyến); khác gốc thì `None`.
pub fn relative_to(base: &str, url: &str) -> Option<String> {
    let url = url.trim();
    if url.starts_with('/') && !url.starts_with("//") {
        return Some(url.to_owned());
    }
    let origin = chat::origin_of(url)?;
    if chat::origin_of(base)? != origin {
        return None;
    }
    let rest = &url[origin.len().min(url.len())..];
    Some(if rest.is_empty() { "/".to_owned() } else { rest.to_owned() })
}

/// Trang xử lý chung (trang của web thêm `desktop=1`) hoặc trang riêng của trợ lý (trừ trang chat): được làm `next` của phiên web cho
/// khung xử lý.
pub fn is_page(path: &str) -> bool {
    if path.starts_with(CASE_PREFIX) || path.starts_with(DETAIL_PREFIX) {
        return chat::is_assistant_page(path);
    }
    let (before, _) = path.split_once('#').unwrap_or((path, ""));
    let (bare, query) = before.split_once('?').unwrap_or((before, ""));
    is_embeddable_path(bare) && query.split('&').any(|p| p == EMBED_PARAM) && clean_tail(path) && path.len() <= page_limit(path)
}

/// Hồ sơ quy trình của một trang xử lý (để đánh dấu đã đọc các thông báo của hồ sơ sau `case-done`).
pub fn case_of_page(path: &str) -> Option<String> {
    let rest = path.strip_prefix(CASE_PREFIX)?;
    let id = rest.split(['?', '#', '/']).next()?;
    valid_thread_id(id).then(|| id.to_owned())
}

/// Địa chỉ trên web của một trang xử lý (mở bằng trình duyệt khi khung không mở được trang, hoặc nút "Mở trên trình duyệt").
pub fn browser_link(page: &str) -> String {
    if let Some(instance) = case_of_page(page) {
        return case_web_link(&instance);
    }
    if let Some(rest) = page.strip_prefix(DETAIL_PREFIX) {
        let id = rest.split(['?', '#']).next().unwrap_or("");
        return format!("{DETAIL_PREFIX}{id}");
    }
    let (before, hash) = match page.split_once('#') {
        Some((before, hash)) => (before, Some(hash)),
        None => (page, None),
    };
    let (path, query) = before.split_once('?').unwrap_or((before, ""));
    let params: Vec<&str> = query.split('&').filter(|p| !p.is_empty() && *p != EMBED_PARAM).collect();
    let mut out = path.to_owned();
    if !params.is_empty() {
        out.push('?');
        out.push_str(&params.join("&"));
    }
    if let Some(hash) = hash {
        out.push('#');
        out.push_str(hash);
    }
    out
}

/// Luật điều hướng của khung xử lý: như khung chat, thêm việc ở lại khung khi đi tới trang phân hệ/lịch cùng gốc (trang đã ở chế độ nhúng
/// nhờ dấu `data-ep-desktop` app gắn cho mọi trang của khung này).
pub fn page_navigation(base: &str, url: &str) -> Navigation {
    if let (Some(origin), Some(base_origin)) = (chat::origin_of(url), chat::origin_of(base)) {
        if origin == base_origin {
            if let Some(path) = relative_to(base, url) {
                let bare = path.split(['?', '#']).next().unwrap_or(&path);
                if is_embeddable_path(bare) || path == crate::workwin::EXPLORER_PAGE || path == crate::workwin::MEETINGS_STUB {
                    return Navigation::Allow;
                }
            }
        }
    }
    chat::navigation(base, url)
}

/// Loại của thông báo theo phân hệ (để lọc, tìm kiếm và hiện nhãn): (mã, nhãn tiếng Việt).
pub fn kind_of(link: &str) -> (&'static str, &'static str) {
    let path = link.split(['?', '#']).next().unwrap_or(link).trim_end_matches('/');
    if target_from_link(link).is_some() {
        return ("chat", "Chat");
    }
    let module = path.strip_prefix("/modules/").map(|rest| rest.split('/').next().unwrap_or(""));
    match (module, path) {
        (Some("procedure"), _) | (_, "/procedures") => ("procedure", "Quy trình"),
        (Some("workspace"), _) => ("workspace", "Dự án & Công việc"),
        (Some("hrm"), _) => ("hrm", "Nhân sự"),
        (Some("finance"), _) => ("finance", "Tài chính"),
        (Some("inventory"), _) => ("inventory", "Kho"),
        (Some("maintenance"), _) => ("maintenance", "Bảo trì"),
        (Some("crm"), _) => ("crm", "Khách hàng"),
        (Some("correspondence"), _) => ("correspondence", "Công văn"),
        (Some("social"), _) => ("social", "Mạng nội bộ"),
        (Some("shared"), _) => ("shared", "Tài liệu"),
        (_, "/calendar") => ("calendar", "Lịch"),
        (_, "/reports") => ("report", "Báo cáo"),
        (_, "/mail") => ("mail", "Thư"),
        // Khách hàng (ERP Connect): `/customers` cũ đã thành tab Chat (`target_from_link` bắt trước), loại "connect" giữ cho thông báo cũ đã lưu.
        _ if path.starts_with("/procedures/") => ("procedure", "Quy trình"),
        _ => ("other", "Khác"),
    }
}

/// Mọi loại để giao diện dựng bộ lọc (thứ tự hiển thị).
pub const KINDS: &[(&str, &str)] = &[
    ("procedure", "Quy trình"),
    ("workspace", "Dự án & Công việc"),
    ("hrm", "Nhân sự"),
    ("finance", "Tài chính"),
    ("inventory", "Kho"),
    ("maintenance", "Bảo trì"),
    ("crm", "Khách hàng"),
    ("correspondence", "Công văn"),
    ("calendar", "Lịch"),
    ("report", "Báo cáo"),
    ("mail", "Thư"),
    ("connect", "Khách hàng (Connect)"),
    ("shared", "Tài liệu"),
    ("social", "Mạng nội bộ"),
    ("chat", "Chat"),
    ("other", "Khác"),
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::ChatTab;

    const ID: &str = "6e62ba50-1fee-405e-8e12-6eaee0603849";
    const BASE: &str = "https://erp.svndts.com";

    fn page(link: &str) -> String {
        match route(link) {
            NoticeRoute::Page(path) => path,
            other => panic!("{link}: {other:?}"),
        }
    }

    #[test]
    fn moi_loai_thong_bao_deu_co_noi_xu_ly_trong_tro_ly() {
        // Quy trình, công việc: trang riêng.
        assert_eq!(page(&format!("/modules/procedure#workspace/{ID}")), format!("/modules/procedure/desktop/xu-ly/{ID}?embed=1"));
        assert_eq!(page(&format!("/modules/workspace?project={ID}#projects/work-item/{ID}")), format!("/modules/workspace/desktop/cong-viec/{ID}?embed=1"));
        assert_eq!(page(&format!("/modules/workspace#my-work/work-item/{ID}")), format!("/modules/workspace/desktop/cong-viec/{ID}?embed=1"));
        // Trang của web ở chế độ nhúng: giữ nguyên `?`/`#` để trang tự mở đúng bản ghi.
        for (link, expected) in [
            (format!("/modules/hrm/approvals?request={ID}"), format!("/modules/hrm/approvals?request={ID}&desktop=1")),
            (format!("/modules/hrm/requests?request={ID}&comment=c1"), format!("/modules/hrm/requests?request={ID}&comment=c1&desktop=1")),
            (format!("/modules/finance/payments/{ID}"), format!("/modules/finance/payments/{ID}?desktop=1")),
            (format!("/modules/inventory#stock/movements/{ID}"), format!("/modules/inventory?desktop=1#stock/movements/{ID}")),
            (format!("/modules/crm#receivables/{ID}?receipt={ID}"), format!("/modules/crm?desktop=1#receivables/{ID}?receipt={ID}")),
            (format!("/modules/correspondence#letters/{ID}"), format!("/modules/correspondence?desktop=1#letters/{ID}")),
            (format!("/modules/maintenance#history/{ID}"), format!("/modules/maintenance?desktop=1#history/{ID}")),
            (format!("/modules/social/posts/{ID}/comments/{ID}"), format!("/modules/social/posts/{ID}/comments/{ID}?desktop=1")),
            (format!("/modules/workspace?project={ID}#projects/calendar/{ID}"), format!("/modules/workspace?project={ID}&desktop=1#projects/calendar/{ID}")),
            (format!("/modules/workspace#tasks/{ID}"), format!("/modules/workspace?desktop=1#tasks/{ID}")),
            (format!("/calendar?event={ID}&at=2026-12-05T01:00:00.000Z"), format!("/calendar?event={ID}&at=2026-12-05T01:00:00.000Z&desktop=1")),
            ("/applications".to_owned(), "/applications?desktop=1".to_owned()),
            ("/modules/procedure?adjustFrom=x#workspace".to_owned(), "/modules/procedure?adjustFrom=x&desktop=1#workspace".to_owned()),
        ] {
            assert_eq!(page(&link), expected, "{link}");
            assert!(is_page(&expected), "máy chủ phải nhận {expected}");
            assert_eq!(browser_link(&expected), link, "mở trên web: bỏ dấu nhúng");
        }
    }

    #[test]
    fn chat_trinh_duyet_va_duong_dan_xau() {
        assert_eq!(route(&format!("/dashboard#chat/{ID}")), NoticeRoute::Chat(ChatTarget { tab: ChatTab::Internal, conversation: Some(ID.into()), work: None }));
        assert!(matches!(route(&format!("/dashboard#chat/work/{ID}")), NoticeRoute::Chat(_)));
        for link in [
            "/login",
            "/dashboard",
            "/account/security",
            "https://evil.test/modules/hrm",
            "//evil.test/modules/hrm",
            "/modules/hrm/../../account",
            "/modules/HRM",
            "/modules/hrm/a b",
            "/modules/hrm?x=a\\b",
            "/modules/hrm?next=//evil.test",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(route(link), NoticeRoute::Browser, "{link:?}");
        }
        assert_eq!(route(&format!("/modules/hrm/approvals?q={}", "a".repeat(400))), NoticeRoute::Browser, "quá dài");
        // Trang riêng của trợ lý nhận nguyên dạng (liên kết trang gửi qua open-external).
        assert_eq!(page(&format!("/modules/workspace/desktop/cong-viec/{ID}?embed=1")), format!("/modules/workspace/desktop/cong-viec/{ID}?embed=1"));
        // Đã có dấu nhúng thì không thêm lần nữa.
        assert_eq!(page("/modules/hrm/requests?desktop=1"), "/modules/hrm/requests?desktop=1");
    }

    #[test]
    fn lien_ket_trong_trang_mo_trang_du_an_day_du() {
        let link = format!("/modules/workspace?project={ID}#projects/work-item/{ID}");
        assert_eq!(route_link(&link), NoticeRoute::Page(format!("/modules/workspace?project={ID}&desktop=1#projects/work-item/{ID}")));
        assert_eq!(route_link(&format!("/modules/procedure#workspace/{ID}")), route(&format!("/modules/procedure#workspace/{ID}")));
    }

    #[test]
    fn trang_xu_ly_va_lien_ket_web() {
        assert!(is_page(&case_path(ID)) && is_page(&detail_path(ID)));
        assert!(!is_page("/desktop/chat?embed=1") && !is_page("/modules/hrm/approvals") && !is_page("/dashboard?desktop=1"));
        assert_eq!(case_of_page(&case_path(ID)).as_deref(), Some(ID));
        assert_eq!(case_of_page("/modules/hrm?desktop=1"), None);
        assert_eq!(browser_link(&case_path(ID)), format!("/modules/procedure#workspace/{ID}"));
        assert_eq!(browser_link(&detail_path(ID)), format!("/modules/workspace/desktop/cong-viec/{ID}"));
    }

    #[test]
    fn dieu_huong_trong_khung_xu_ly() {
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/modules/hrm/requests?request=1"), Navigation::Allow);
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/calendar?event=1"), Navigation::Allow);
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/api/auth/v1/me?assistant=explorer"), Navigation::Allow, "địa chỉ giao diện Explorer của cửa sổ Tài liệu");
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/api/auth/v1/me?assistant=meetings"), Navigation::Allow);
        assert_ne!(page_navigation(BASE, "https://erp.svndts.com/api/auth/v1/me"), Navigation::Allow, "chỉ đúng địa chỉ có dấu, không mở cả /api");
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/modules/procedure/desktop/xu-ly/PI-1?embed=1"), Navigation::Allow);
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/login?next=x"), Navigation::SessionExpired);
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/dashboard"), Navigation::External("https://erp.svndts.com/dashboard".into()));
        assert_eq!(page_navigation(BASE, "https://evil.test/modules/hrm"), Navigation::External("https://evil.test/modules/hrm".into()));
        assert_eq!(page_navigation(BASE, "javascript:alert(1)"), Navigation::Block);
    }

    #[test]
    fn link_hop_mo_cua_so_hop_rieng() {
        for link in ["/meet/k3m9x2tq7d4h", "/meet/K3M9X2TQ7D4H/", "/meet/k3m9x2tq7d4h?utm=zalo"] {
            assert_eq!(route(link), NoticeRoute::Meeting("k3m9x2tq7d4h".into()), "{link}");
            assert_eq!(route_link(link), NoticeRoute::Meeting("k3m9x2tq7d4h".into()), "{link}");
        }
        // Sai dạng: không thành cửa sổ họp (trình duyệt như mọi đường dẫn lạ).
        for link in ["/meet/ngan", "/meet/k3m9x2tq7d4h/x", "/meet/", "//evil.test/meet/k3m9x2tq7d4h", "https://evil.test/meet/k3m9x2tq7d4h"] {
            assert_eq!(route(link), NoticeRoute::Browser, "{link}");
        }
        // Liên kết tuyệt đối cùng gốc đi qua `relative_to` rồi mới định tuyến.
        let link = relative_to(BASE, "https://erp.svndts.com/meet/k3m9x2tq7d4h").unwrap();
        assert_eq!(route_link(&link), NoticeRoute::Meeting("k3m9x2tq7d4h".into()));
        assert_eq!(relative_to(BASE, "https://evil.test/meet/k3m9x2tq7d4h"), None);
        // Trang họp không phải trang nhúng của khung xử lý, và khung xử lý chuyển link họp cho app (không thay trang).
        assert!(!is_page("/meet/k3m9x2tq7d4h?desktop=1"));
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/meet/k3m9x2tq7d4h"), Navigation::Meeting("k3m9x2tq7d4h".into()));
    }

    #[test]
    fn lien_ket_tuyet_doi_cung_goc_thanh_tuong_doi() {
        assert_eq!(relative_to(BASE, "https://ERP.svndts.com/modules/hrm?x=1").as_deref(), Some("/modules/hrm?x=1"));
        assert_eq!(relative_to(BASE, "/modules/hrm").as_deref(), Some("/modules/hrm"));
        assert_eq!(relative_to(BASE, "https://evil.test/modules/hrm"), None);
        assert_eq!(relative_to(BASE, "//evil.test/x"), None);
    }

    #[test]
    fn loai_thong_bao_theo_phan_he() {
        assert_eq!(kind_of("/modules/hrm/approvals?request=1").1, "Nhân sự");
        assert_eq!(kind_of("/modules/procedure#workspace/1").0, "procedure");
        assert_eq!(kind_of("/calendar?event=1").0, "calendar");
        assert_eq!(kind_of("/mail?account=1&uid=2"), ("mail", "Thư"));
        assert!(is_mail_link("/mail") && is_mail_link("/mail/") && is_mail_link("/mail?account=1&uid=2") && is_mail_link("/mail#x"));
        assert!(!is_mail_link("/mailbox") && !is_mail_link("/modules/mail") && !is_mail_link("/x?next=/mail"));
        assert_eq!(kind_of("/dashboard#chat/1").0, "chat");
        assert_eq!(kind_of("/applications").0, "other");
        assert!(KINDS.iter().any(|(key, _)| *key == kind_of("/modules/crm#orders/1").0));
    }

    const NAS_LONG: &str = "/modules/shared/nas?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG%202025/Kh%C3%A1ch%20h%C3%A0ng%20%C4%90%E1%BB%93ng%20Nai/Nh%C3%A0%20m%C3%A1y%20Long%20Th%C3%A0nh/B%C3%A1o%20gi%C3%A1%20th%C3%A1ng%2012/H%C4%90%20s%E1%BB%91%2001-2026%20b%E1%BA%A3n%20k%C3%BD%20cu%E1%BB%91i%20c%C3%B9ng%20%C4%91%C3%A3%20duy%E1%BB%87t.pdf";

    #[test]
    fn lien_ket_kho_nas_mo_trong_cua_so_cua_tro_ly_ke_ca_khi_dai() {
        // Đường dẫn tiếng Việt mã hoá % dài hơn trần 300 của các trang khác nhưng vẫn mở trong app (trang web Kho NAS ở chế độ nhúng).
        assert!(NAS_LONG.len() > MAX_PAGE_PATH && NAS_LONG.len() < MAX_NAS_PAGE_PATH, "{}", NAS_LONG.len());
        assert_eq!(page(NAS_LONG), format!("{NAS_LONG}&desktop=1"));
        assert_eq!(route_link(NAS_LONG), NoticeRoute::Page(format!("{NAS_LONG}&desktop=1")));
        assert!(is_page(&format!("{NAS_LONG}&desktop=1")));
        assert_eq!(page("/modules/shared/nas?share=PH%C3%92NG%20OM"), "/modules/shared/nas?share=PH%C3%92NG%20OM&desktop=1");
        // Liên kết tuyệt đối cùng gốc: đổi sang đường dẫn tương đối rồi mở như trên.
        let absolute = format!("{BASE}{NAS_LONG}");
        assert_eq!(relative_to(BASE, &absolute).map(|link| route_link(&link)), Some(NoticeRoute::Page(format!("{NAS_LONG}&desktop=1"))));
        // Địa chỉ trên web để mở bằng trình duyệt: bỏ dấu nhúng, giữ nguyên liên kết.
        assert_eq!(browser_link(&format!("{NAS_LONG}&desktop=1")), NAS_LONG);
    }

    #[test]
    fn lien_ket_kho_nas_qua_tran_hoac_sai_dang_thi_mo_bang_trinh_duyet() {
        let too_long = format!("/modules/shared/nas?share=SAVINA&path={}", "a".repeat(MAX_NAS_PAGE_PATH));
        assert_eq!(route_link(&too_long), NoticeRoute::Browser);
        // Không phải liên kết Kho NAS thì vẫn trần 300 như mọi trang khác.
        let long_other = format!("/modules/shared/other?x={}", "a".repeat(MAX_PAGE_PATH));
        assert_eq!(route_link(&long_other), NoticeRoute::Browser);
        for bad in [
            "/modules/shared/nas?share=SAVINA&path=a b",
            "/modules/shared/nas?share=SAVINA&path=a//b",
            "/modules/shared/nas?share=SAVINA&path=a\\b",
            "/modules/shared/nas?share=SA\nVINA",
            "//evil.test/modules/shared/nas?share=SAVINA",
        ] {
            assert_eq!(route_link(bad), NoticeRoute::Browser, "{bad:?}");
        }
        assert!(is_nas_link("/modules/shared/nas?share=SAVINA"));
        assert!(is_nas_link("/modules/shared/nas/?x=1&share=SAVINA#a"));
        for not in ["/modules/shared/nas", "/modules/shared/nas?share=", "/modules/shared/nasx?share=A", "/modules/shared?share=A", "/modules/hrm/nas?share=A"] {
            assert!(!is_nas_link(not), "{not:?}");
        }
    }

    #[test]
    fn lich_dieu_xe_bao_cao_va_lien_ket_phan_he_moi_mo_dung_trang_trong_tro_ly() {
        let at = "2026-12-01T01%3A00%3A00.000Z";
        for (link, expected) in [
            // Thông báo điều xe (`fleetDispatchLink`) và đăng ký xe (`fleetRequestLink`): tab Điều xe của Lịch, mở đúng lịch/đăng ký.
            (format!("/calendar?dispatch={ID}&at={at}"), format!("/calendar?dispatch={ID}&at={at}&desktop=1")),
            (format!("/calendar?fleetRequest={ID}"), format!("/calendar?fleetRequest={ID}&desktop=1")),
            // Báo cáo tuỳ biến là ứng dụng lõi như Lịch.
            ("/reports".to_owned(), "/reports?desktop=1".to_owned()),
            (format!("/reports?r={ID}"), format!("/reports?r={ID}&desktop=1")),
            ("/reports?edit=new".to_owned(), "/reports?edit=new&desktop=1".to_owned()),
            // Mail (ứng dụng lõi): thông báo thư mới `core.mail.received` mở đúng thư trong hộp thư đó.
            (format!("/mail?account={ID}&uid=42"), format!("/mail?account={ID}&uid=42&desktop=1")),
            // Liên kết trong chuông của các phân hệ (báo giá, hợp đồng, đơn hàng, công văn, quyết định/phụ lục nhân sự, điều động...).
            (format!("/modules/crm#quotes/{ID}"), format!("/modules/crm?desktop=1#quotes/{ID}")),
            (format!("/modules/crm#contracts/{ID}"), format!("/modules/crm?desktop=1#contracts/{ID}")),
            (format!("/modules/crm#orders/{ID}"), format!("/modules/crm?desktop=1#orders/{ID}")),
            (format!("/modules/crm#tasks/{ID}"), format!("/modules/crm?desktop=1#tasks/{ID}")),
            (format!("/modules/hrm/secondments?order={ID}"), format!("/modules/hrm/secondments?order={ID}&desktop=1")),
            (format!("/modules/hrm/decisions?decision={ID}"), format!("/modules/hrm/decisions?decision={ID}&desktop=1")),
            (format!("/modules/hrm/profile?view=payslips&selected={ID}"), format!("/modules/hrm/profile?view=payslips&selected={ID}&desktop=1")),
            (format!("/modules/hrm/payroll?view=payslip-feedback&selected={ID}"), format!("/modules/hrm/payroll?view=payslip-feedback&selected={ID}&desktop=1")),
            (format!("/modules/finance/receipts/{ID}"), format!("/modules/finance/receipts/{ID}?desktop=1")),
            ("/modules/inventory#issue-requests".to_owned(), "/modules/inventory?desktop=1#issue-requests".to_owned()),
            ("/modules/social/pending".to_owned(), "/modules/social/pending?desktop=1".to_owned()),
            ("/modules/procedure#workspace".to_owned(), "/modules/procedure?desktop=1#workspace".to_owned()),
        ] {
            assert_eq!(page(&link), expected, "{link}");
            assert!(is_page(&expected), "máy chủ phải nhận {expected}");
            assert_eq!(browser_link(&expected), link, "mở trên web: bỏ dấu nhúng");
        }
        // Lạ: vẫn trình duyệt.
        for link in ["/reportsx", "/reports/../account", "/reports?x=a b", "//evil.test/reports", "/report", "/customersx", "/customers/../account", "/customer"] {
            assert_eq!(route(link), NoticeRoute::Browser, "{link:?}");
        }
        assert_eq!(page_navigation(BASE, "https://erp.svndts.com/reports?r=1"), Navigation::Allow);
        assert_eq!(page_navigation(BASE, &format!("https://erp.svndts.com/calendar?fleetRequest={ID}")), Navigation::Allow);
        // Nhãn/loại để lọc: Lịch, Báo cáo, Tài liệu (Kho NAS).
        assert_eq!(kind_of(&format!("/calendar?dispatch={ID}&at=x")), ("calendar", "Lịch"));
        assert_eq!(kind_of(&format!("/calendar?fleetRequest={ID}")), ("calendar", "Lịch"));
        assert_eq!(kind_of("/reports?r=1"), ("report", "Báo cáo"));
        // Khách hàng (ERP Connect): web bỏ trang riêng `/customers`; liên kết cũ của thông báo (`connectStaffWebLink`) và `#chat/khach/<id>` mở tab Chat
        // đúng hội thoại khách (trang chat tự chuyển sang tab con Khách hàng).
        assert_eq!(kind_of(&format!("/customers?conversation={ID}")), ("chat", "Chat"));
        assert_eq!(route(&format!("/customers?conversation={ID}")), NoticeRoute::Chat(ChatTarget { tab: ChatTab::Internal, conversation: Some(ID.to_owned()), work: None }));
        assert_eq!(route("/customers?view=waiting"), NoticeRoute::Chat(ChatTarget::tab(ChatTab::Internal)));
        assert_eq!(route(&format!("/dashboard#chat/khach/{ID}")), NoticeRoute::Chat(ChatTarget { tab: ChatTab::Internal, conversation: Some(ID.to_owned()), work: None }));
        assert_eq!(route("/dashboard#chat/khach"), NoticeRoute::Chat(ChatTarget::tab(ChatTab::Internal)));
        assert_eq!(route("/customers?conversation=x y"), NoticeRoute::Chat(ChatTarget::tab(ChatTab::Internal)), "mã sai dạng: chỉ mở tab");
        assert_eq!(kind_of("/modules/shared/nas?share=A"), ("shared", "Tài liệu"));
        assert!(KINDS.iter().any(|(key, _)| *key == "report") && KINDS.iter().any(|(key, _)| *key == "shared"));
    }

    #[test]
    fn dich_kho_nas_giai_ma_utf8_dau_cach_va_ky_tu_dac_biet() {
        let target = |link: &str| nas_target(link);
        let want = |share: &str, path: &str| Some(NasTarget { share: share.into(), path: path.into() });
        assert_eq!(target("/modules/shared/nas?share=SAVINA"), want("SAVINA", ""));
        assert_eq!(target("/modules/shared/nas?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG%202025/H%C4%90%2001-2026.pdf&desktop=1"), want("SAVINA", "01. HỢP ĐỒNG 2025/HĐ 01-2026.pdf"));
        // Thư mục chia sẻ có dấu cách/chữ Việt; dấu `+` là dấu cách như URLSearchParams; `%2B` là chữ `+`; ngoặc, `&`, `#`, `%` mã hoá.
        assert_eq!(target("/modules/shared/nas?share=PH%C3%92NG%20OM&path=a+b/c%2B%2B/(1)%20%26%20%2312%25.pdf"), want("PHÒNG OM", "a b/c++/(1) & #12%.pdf"));
        // Thứ tự tham số tự do, neo bỏ qua, `/` đầu/cuối và thừa được gọn như web.
        assert_eq!(target("/modules/shared/nas?path=/x//y/&share=S#frag"), want("S", "x/y"));
        assert_eq!(target("/modules/shared/nas/?share=S&path=a"), want("S", "a"));
        // Sai dạng: từ chối hết.
        for bad in [
            "/modules/shared/nas",
            "/modules/shared/nas?share=",
            "/modules/shared/nas?share=S&path=..%2Fx",
            "/modules/shared/nas?share=S&path=a/../b",
            "/modules/shared/nas?share=S&path=./a",
            "/modules/shared/nas?share=S&path=a%5Cb",
            "/modules/shared/nas?share=S&path=a%0Ab",
            "/modules/shared/nas?share=S&path=a%00b",
            "/modules/shared/nas?share=S&path=%FF",
            "/modules/shared/nas?share=S&path=%EF%BF%BD",
            "/modules/shared/nas?share=S&path=%zz",
            "/modules/shared/nas?share=a%2Fb",
            "/modules/shared/nas?share=..",
            "/modules/shared/nas?share=a%5Cb",
            "/modules/hrm/nas?share=S",
        ] {
            assert_eq!(target(bad), None, "{bad:?}");
        }
        // Dấu `web=1`: mở trang web Kho NAS (dự phòng), không vào Explorer.
        assert_eq!(target("/modules/shared/nas?share=S&path=a&web=1"), None);
        assert_eq!(page("/modules/shared/nas?share=S&path=a&web=1"), "/modules/shared/nas?share=S&path=a&web=1&desktop=1");
        let segment = "a".repeat(256);
        assert_eq!(target(&format!("/modules/shared/nas?share=S&path={segment}")), None, "đoạn quá 255 ký tự");
        assert!(target(&format!("/modules/shared/nas?share=S&path={}", "a".repeat(255))).is_some());
        assert_eq!(target(&format!("/modules/shared/nas?share={segment}")), None);
        let many = vec!["a".repeat(200); 21].join("/");
        assert_eq!(target(&format!("/modules/shared/nas?share=S&path={many}")), None, "quá 4000 ký tự");
    }
}
