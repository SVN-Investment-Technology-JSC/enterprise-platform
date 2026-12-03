//! Trợ lý gắn cố định với tài khoản đã liên kết (KHÔNG đi theo phiên web). Đổi sang tài khoản khác chỉ khi người dùng đồng ý:
//! web mở `svnerp-assistant://link?code=<mã>` (nút "Chuyển trợ lý sang tài khoản này") → app hỏi xác nhận trong giao diện nội bộ.
//! Phần quyết định thuần ở đây để kiểm thử được.

use serde::Serialize;

/// Tài khoản mà một mã liên kết sẽ gắn máy vào (server mô tả mã mà KHÔNG đổi nó; không có endpoint thì `None`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CodeOwner {
    pub user_id: Option<String>,
    pub user_name: Option<String>,
}

/// Tài khoản máy đang gắn.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CurrentAccount {
    pub user_id: Option<String>,
    pub user_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SwitchDecision {
    /// Đổi mã lấy khoá ngay, không hỏi.
    Proceed,
    /// Hỏi người dùng; `to` là tên tài khoản mới nếu biết.
    Ask { to: Option<String> },
}

/// Có phải CÙNG tài khoản: chỉ khi cả hai bên có mã người dùng và bằng nhau. Chỉ trùng tên thì không đủ (hai người trùng tên), nên hỏi.
pub fn same_account(current: &CurrentAccount, owner: Option<&CodeOwner>) -> bool {
    match (current.user_id.as_deref(), owner.and_then(|o| o.user_id.as_deref())) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// Quyết định khi nhận mã liên kết:
/// - chưa liên kết → đổi ngay (cài tự động bằng tệp có mã trong tên, lần liên kết đầu);
/// - `quiet` (`--silent`, IT chủ động) → đổi ngay, không hỏi;
/// - cùng tài khoản → liên kết lại im lặng;
/// - tài khoản khác hoặc không biết (server không mô tả được mã) → hỏi.
pub fn decide(linked: bool, quiet: bool, current: &CurrentAccount, owner: Option<&CodeOwner>) -> SwitchDecision {
    if !linked || quiet || same_account(current, owner) {
        return SwitchDecision::Proceed;
    }
    SwitchDecision::Ask { to: owner.and_then(|o| o.user_name.clone()).filter(|n| !n.trim().is_empty()) }
}

/// Câu hỏi đưa lên giao diện (`switchRequest` trong ảnh chụp trạng thái).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchRequest {
    /// Tên tài khoản hiện tại ("tài khoản hiện tại" nếu chưa biết tên).
    pub from: String,
    /// Tên tài khoản mới ("tài khoản mới" nếu server không mô tả được).
    pub to: String,
}

pub fn switch_request(current: &CurrentAccount, to: Option<&str>) -> SwitchRequest {
    SwitchRequest {
        from: current.user_name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "tài khoản hiện tại".into()),
        to: to.map(str::to_owned).unwrap_or_else(|| "tài khoản mới".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn me() -> CurrentAccount {
        CurrentAccount { user_id: Some("u-1".into()), user_name: Some("Nguyễn Văn A".into()) }
    }

    fn owner(id: Option<&str>, name: Option<&str>) -> CodeOwner {
        CodeOwner { user_id: id.map(str::to_owned), user_name: name.map(str::to_owned) }
    }

    #[test]
    fn chua_lien_ket_hoac_im_lang_thi_khong_hoi() {
        assert_eq!(decide(false, false, &CurrentAccount::default(), Some(&owner(Some("u-2"), Some("B")))), SwitchDecision::Proceed);
        assert_eq!(decide(false, false, &CurrentAccount::default(), None), SwitchDecision::Proceed, "tệp có mã trong tên, máy mới");
        assert_eq!(decide(true, true, &me(), Some(&owner(Some("u-2"), Some("B")))), SwitchDecision::Proceed, "IT --silent chủ động");
        assert_eq!(decide(true, true, &me(), None), SwitchDecision::Proceed);
    }

    #[test]
    fn cung_tai_khoan_thi_lien_ket_lai_im_lang() {
        assert_eq!(decide(true, false, &me(), Some(&owner(Some("u-1"), Some("Nguyễn Văn A")))), SwitchDecision::Proceed);
    }

    #[test]
    fn tai_khoan_khac_hoac_khong_ro_thi_hoi() {
        assert_eq!(decide(true, false, &me(), Some(&owner(Some("u-2"), Some("Trần B")))), SwitchDecision::Ask { to: Some("Trần B".into()) });
        // Server không mô tả được mã: hỏi, ghi "tài khoản mới".
        assert_eq!(decide(true, false, &me(), None), SwitchDecision::Ask { to: None });
        // Chỉ biết tên (không có mã người dùng) hoặc chỉ trùng tên: không đủ để coi là cùng người.
        assert_eq!(decide(true, false, &me(), Some(&owner(None, Some("Nguyễn Văn A")))), SwitchDecision::Ask { to: Some("Nguyễn Văn A".into()) });
        let unknown_me = CurrentAccount { user_id: None, user_name: Some("Nguyễn Văn A".into()) };
        assert_eq!(decide(true, false, &unknown_me, Some(&owner(Some("u-1"), None))), SwitchDecision::Ask { to: None }, "bản cũ chưa lưu mã người dùng");
        assert_eq!(decide(true, false, &me(), Some(&owner(Some("u-2"), Some("  ")))), SwitchDecision::Ask { to: None });
    }

    #[test]
    fn cau_hoi_dua_len_giao_dien() {
        assert_eq!(switch_request(&me(), Some("Trần B")), SwitchRequest { from: "Nguyễn Văn A".into(), to: "Trần B".into() });
        assert_eq!(switch_request(&CurrentAccount::default(), None), SwitchRequest { from: "tài khoản hiện tại".into(), to: "tài khoản mới".into() });
        let json = serde_json::to_value(switch_request(&me(), None)).unwrap();
        assert_eq!(json, serde_json::json!({"from": "Nguyễn Văn A", "to": "tài khoản mới"}));
    }
}
