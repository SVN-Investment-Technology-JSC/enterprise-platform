//! Mô hình dùng chung, không phụ thuộc hệ điều hành (kiểm thử được trên mọi máy).

use serde::{Deserialize, Serialize};

/// Địa chỉ ERP mặc định; đổi bằng biến môi trường `ERP_ASSISTANT_BASE_URL` (dùng khi thử ở máy chủ khác).
pub const DEFAULT_BASE_URL: &str = "https://erp.svndts.com";

/// Loại thông báo: để người dùng bật/tắt từng loại.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Thông báo trên chuông: giao việc, quy trình, duyệt, lịch, điều xe...
    Notification,
    /// Chat nội bộ (công ty, 1-1, nhóm).
    Chat,
    /// Chat trong công việc hoặc dự án, nhắc tên.
    WorkChat,
}

/// Một thông báo gửi tới trợ lý.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notice {
    /// Dùng để khử trùng khi server gửi lại.
    pub id: String,
    pub kind: Kind,
    pub title: String,
    #[serde(default)]
    pub body: String,
    /// Đường dẫn tương đối trong ERP, vd `/modules/procedure#workspace/PR-...`. Luôn bắt đầu bằng `/`.
    pub link: String,
}

/// Ghép đường dẫn tương đối của thông báo với địa chỉ ERP để mở. Chỉ chấp nhận đường dẫn tương đối của chính ERP:
/// dữ liệu từ server không bao giờ được phép đưa người dùng tới trang khác hay mở lệnh khác (`file:`, `javascript:`...).
pub fn link_url(base: &str, link: &str) -> Option<String> {
    let base = base.trim_end_matches('/');
    if !(base.starts_with("https://") || base.starts_with("http://localhost") || base.starts_with("http://127.0.0.1")) {
        return None;
    }
    if !link.starts_with('/') || link.starts_with("//") || link.starts_with("/\\") || link.contains(['\\', '\r', '\n', '\0']) {
        return None;
    }
    Some(format!("{base}{link}"))
}

#[cfg(test)]
mod tests {
    use super::*;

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
    }

    #[test]
    fn chi_tin_dia_chi_erp_https_hoac_may_noi_bo() {
        assert_eq!(link_url("ftp://erp", "/x"), None);
        assert_eq!(link_url("http://erp.svndts.com", "/x"), None);
        assert!(link_url("http://localhost:8090", "/x").is_some());
    }
}
