//! Mô hình dùng chung, không phụ thuộc hệ điều hành (kiểm thử được trên mọi máy).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::clock;

/// Địa chỉ ERP mặc định; đổi bằng biến môi trường `ERP_ASSISTANT_BASE_URL` (dùng khi thử ở máy chủ khác).
pub const DEFAULT_BASE_URL: &str = "https://erp.svndts.com";

/// Phiên bản app: CI đặt `ASSISTANT_VERSION` = `<major.minor của Cargo.toml>.<số lần chạy CI>` khi dựng (trùng số trong `latest.json`);
/// dựng tay thì là phiên bản của Cargo.toml. Dùng để so khi tự cập nhật, gửi server (`appVersion`) và hiện trong Cài đặt.
pub const APP_VERSION: &str = match option_env!("ASSISTANT_VERSION") {
    Some(version) if !version.is_empty() => version,
    _ => env!("CARGO_PKG_VERSION"),
};

pub const MAX_ID: usize = 100;
pub const MAX_TITLE: usize = 200;
pub const MAX_BODY: usize = 1000;
pub const MAX_LINK: usize = 500;
/// Liên kết Kho NAS (tên thư mục, tệp tiếng Việt mã hoá %) dài hơn: trần riêng.
pub const MAX_NAS_LINK: usize = 1300;

/// Ba mục thông báo (hợp đồng: `docs/desktop-assistant.md`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    /// Chuông thông báo: giao việc, quy trình, duyệt, lịch, điều xe...
    Notification,
    /// Chat (nội bộ: công ty, 1-1, nhóm; và khách hàng ERP Connect).
    Chat,
    /// Chat trong công việc hoặc dự án, nhắc tên.
    WorkChat,
}

impl Category {
    pub const ALL: [Category; 3] = [Category::Notification, Category::Chat, Category::WorkChat];

    pub fn as_str(self) -> &'static str {
        match self {
            Category::Notification => "notification",
            Category::Chat => "chat",
            Category::WorkChat => "work_chat",
        }
    }

    pub fn parse(text: &str) -> Option<Category> {
        Category::ALL.into_iter().find(|category| category.as_str() == text)
    }

    /// Nhãn hiển thị cho người dùng.
    pub fn label(self) -> &'static str {
        match self {
            Category::Notification => "Thông báo",
            Category::Chat => "Chat",
            Category::WorkChat => "Chat công việc",
        }
    }
}

/// Một thông báo gửi tới trợ lý.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    /// Dùng để khử trùng khi server gửi lại.
    pub id: String,
    pub category: Category,
    pub title: String,
    #[serde(default)]
    pub body: String,
    /// Đường dẫn tương đối trong ERP, vd `/modules/procedure#workspace/PR-...`. Luôn bắt đầu bằng `/`.
    pub link: String,
    /// ISO 8601. Sai dạng thì thay bằng giờ nhận.
    #[serde(default)]
    pub occurred_at: String,
    /// `true`: người dùng không mở web lúc phát sinh, nên hiện thông báo Windows. `false`: chỉ ghi vào danh sách.
    #[serde(default)]
    pub alert: bool,
    /// Server báo mục này đã đọc (đọc trên web từ trước hoặc sau đó; hợp đồng mục 3b). Vắng = chưa đọc.
    #[serde(default)]
    pub read: bool,
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn clean_text(value: Option<&Value>, max: usize) -> String {
    let text = value.and_then(Value::as_str).unwrap_or("");
    // Bỏ ký tự điều khiển (trừ xuống dòng, tab trong nội dung) để không phá giao diện hay nhật ký.
    let cleaned: String = text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    truncate_chars(cleaned.trim(), max)
}

impl Notice {
    /// Đọc một thông báo từ dữ liệu của server (KHÔNG tin cậy): cắt độ dài, bỏ mục sai dạng, không panic.
    pub fn from_value(value: &Value) -> Option<Notice> {
        let object = value.as_object()?;
        let id = clean_text(object.get("id"), MAX_ID);
        if id.is_empty() || id.chars().any(char::is_whitespace) {
            return None;
        }
        let category = Category::parse(object.get("category")?.as_str()?)?;
        let title = clean_text(object.get("title"), MAX_TITLE);
        if title.is_empty() {
            return None;
        }
        let link = object.get("link")?.as_str()?;
        if !valid_link(link) {
            return None;
        }
        let occurred_at = object
            .get("occurredAt")
            .and_then(Value::as_str)
            .filter(|text| clock::parse_iso_secs(text).is_some())
            .map(str::to_owned)
            .unwrap_or_else(|| clock::iso_from_secs(clock::now_secs()));
        Some(Notice {
            id,
            category,
            title,
            body: clean_text(object.get("body"), MAX_BODY),
            link: link.to_owned(),
            occurred_at,
            alert: object.get("alert").and_then(Value::as_bool).unwrap_or(false),
            read: object.get("read").and_then(Value::as_bool).unwrap_or(false),
        })
    }

    /// Giây UTC của thời điểm phát sinh (để sắp xếp); sai dạng thì 0.
    pub fn occurred_secs(&self) -> u64 {
        clock::parse_iso_secs(&self.occurred_at).unwrap_or(0)
    }
}

/// Đường dẫn tương đối hợp lệ của ERP: bắt đầu bằng một dấu `/`, không có `\`, ký tự điều khiển, dài tối đa 500.
pub fn valid_link(link: &str) -> bool {
    link.starts_with('/')
        && !link.starts_with("//")
        && link.len() <= if crate::route::is_nas_link(link) { MAX_NAS_LINK } else { MAX_LINK }
        && !link.contains('\\')
        && !link.chars().any(char::is_control)
}

/// Ghép đường dẫn tương đối của thông báo với địa chỉ ERP để mở. Chỉ chấp nhận đường dẫn tương đối của chính ERP:
/// dữ liệu từ server không bao giờ được phép đưa người dùng tới trang khác hay mở lệnh khác (`file:`, `javascript:`...).
pub fn link_url(base: &str, link: &str) -> Option<String> {
    let base = base.trim_end_matches('/');
    if !(base.starts_with("https://") || base.starts_with("http://localhost") || base.starts_with("http://127.0.0.1")) {
        return None;
    }
    if !valid_link(link) {
        return None;
    }
    Some(format!("{base}{link}"))
}

/// Địa chỉ trang xác nhận liên kết. Server trả `verifyPath` (đường dẫn tương đối của ERP, mục 1a của hợp đồng); chấp nhận thêm địa chỉ
/// tuyệt đối cũ nếu cùng địa chỉ ERP. Giá trị lạ thì dựng lại từ mã người dùng. Mã người dùng sai dạng thì không mở gì.
pub fn verify_target(base: &str, from_server: &str, user_code: &str) -> Option<String> {
    let base = base.trim_end_matches('/');
    if user_code.is_empty() || user_code.len() > 32 || !user_code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return None;
    }
    if from_server.starts_with('/') {
        if let Some(url) = link_url(base, from_server) {
            return Some(url);
        }
    } else if from_server.starts_with(&format!("{base}/")) && !from_server.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Some(from_server.to_owned());
    }
    link_url(base, &format!("/account/desktop-assistant?code={user_code}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mo_duong_dan_tuong_doi_cua_erp() {
        assert_eq!(
            link_url("https://erp.svndts.com/", "/modules/procedure#workspace/PR-1"),
            Some("https://erp.svndts.com/modules/procedure#workspace/PR-1".into())
        );
    }

    #[test]
    fn tu_choi_moi_thu_khong_phai_duong_dan_tuong_doi() {
        for bad in [
            "https://evil.test",
            "//evil.test",
            "/\\evil.test",
            "javascript:alert(1)",
            "file:///c:/windows",
            "modules/x",
            "",
            "/ok\r\nHost: evil",
        ] {
            assert_eq!(link_url("https://erp.svndts.com", bad), None, "{bad:?}");
        }
        assert_eq!(link_url("https://erp.svndts.com", &format!("/{}", "a".repeat(600))), None);
    }

    #[test]
    fn chi_tin_dia_chi_erp_https_hoac_may_noi_bo() {
        assert_eq!(link_url("ftp://erp", "/x"), None);
        assert_eq!(link_url("http://erp.svndts.com", "/x"), None);
        assert!(link_url("http://localhost:8090", "/x").is_some());
    }

    #[test]
    fn doc_thong_bao_hop_le_va_cat_do_dai() {
        let long = "x".repeat(5000);
        let notice = Notice::from_value(&json!({
            "id": "n-1", "category": "work_chat", "title": long, "body": long,
            "link": "/dashboard#chat/abc", "occurredAt": "2026-12-03T10:42:00.000Z", "alert": true
        }))
        .expect("hợp lệ");
        assert_eq!(notice.category, Category::WorkChat);
        assert_eq!(notice.title.chars().count(), MAX_TITLE);
        assert_eq!(notice.body.chars().count(), MAX_BODY);
        assert!(notice.alert);
        assert_eq!(notice.occurred_secs(), 1_796_294_520);
    }

    #[test]
    fn bo_muc_sai_dang_khong_panic() {
        let base = json!({"id": "n-1", "category": "chat", "title": "T", "link": "/x"});
        assert!(Notice::from_value(&base).is_some());
        for (key, bad) in [
            ("id", json!("")),
            ("id", json!("có khoảng trắng")),
            ("id", json!(5)),
            ("category", json!("khac")),
            ("title", json!("   ")),
            ("link", json!("https://evil.test")),
            ("link", json!("//evil.test")),
            ("link", json!(null)),
        ] {
            let mut value = base.clone();
            value[key] = bad;
            assert!(Notice::from_value(&value).is_none(), "{key}");
        }
        for junk in [json!(null), json!([]), json!("x"), json!(42), json!({})] {
            assert!(Notice::from_value(&junk).is_none());
        }
    }

    #[test]
    fn alert_thieu_thi_khong_bao_va_gio_sai_thi_lay_gio_nhan() {
        let notice = Notice::from_value(&json!({"id": "a", "category": "notification", "title": "T", "link": "/x", "occurredAt": "hôm qua"})).unwrap();
        assert!(!notice.alert);
        assert!(notice.occurred_secs() > 1_700_000_000);
    }

    #[test]
    fn bo_ky_tu_dieu_khien_trong_tieu_de() {
        let notice = Notice::from_value(&json!({"id": "a", "category": "chat", "title": "A\u{0007}B\u{001b}[31m", "link": "/x"})).unwrap();
        assert!(!notice.title.chars().any(char::is_control));
    }

    #[test]
    fn dia_chi_xac_nhan_ghep_verify_path_va_chi_mo_khi_cung_erp() {
        let base = "https://erp.svndts.com";
        let same = "https://erp.svndts.com/account/desktop-assistant?code=WXYZ-2345";
        assert_eq!(verify_target(base, "/account/desktop-assistant?code=WXYZ-2345", "WXYZ-2345"), Some(same.into()));
        assert_eq!(verify_target(base, same, "WXYZ-2345"), Some(same.into()), "địa chỉ tuyệt đối cũ cùng ERP vẫn nhận");
        assert_eq!(verify_target(base, "https://evil.test/x", "WXYZ-2345"), Some(same.into()));
        assert_eq!(verify_target(base, "//evil.test/x", "WXYZ-2345"), Some(same.into()));
        assert_eq!(verify_target(base, "", "WXYZ-2345"), Some(same.into()));
        assert_eq!(verify_target(base, same, "bad code!"), None);
        assert_eq!(verify_target(base, same, ""), None);
    }

    #[test]
    fn the_loai_doc_ghi_snake_case() {
        assert_eq!(serde_json::to_string(&Category::WorkChat).unwrap(), "\"work_chat\"");
        assert_eq!(Category::parse("chat"), Some(Category::Chat));
        assert_eq!(Category::parse("Chat"), None);
        assert_eq!(Category::Chat.label(), "Chat");
    }

    #[test]
    fn lien_ket_kho_nas_duoc_dai_hon_cac_duong_dan_khac() {
        let long = |prefix: &str, n: usize| format!("{prefix}{}", "a".repeat(n));
        assert!(!valid_link(&long("/modules/hrm/approvals?x=", MAX_LINK)));
        assert!(valid_link(&long("/modules/shared/nas?share=SAVINA&path=", MAX_LINK)));
        assert!(!valid_link(&long("/modules/shared/nas?share=SAVINA&path=", MAX_NAS_LINK)));
        assert!(link_url("https://erp.svndts.com", &long("/modules/shared/nas?share=S&path=", 700)).is_some());
    }
}
