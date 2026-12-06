//! Tìm kiếm trong danh sách thông báo của trợ lý (mục 4b). Dữ liệu chỉ nằm trên máy (kho của app: tối đa 200 mục mỗi mục ghi đĩa, phần
//! tải thêm giữ trong bộ nhớ; máy chủ giữ 14 ngày/500 mục và khoá thiết bị KHÔNG gọi được API tìm thông báo của web), nên tìm CỤC BỘ:
//! không dấu, không phân biệt hoa thường, mọi từ phải có mặt trong tiêu đề / nội dung / người gửi (nằm trong tiêu đề) / tên loại; kết
//! hợp lọc theo loại (phân hệ) và trạng thái đã đọc. Thuần, có test.

use serde::Serialize;

use crate::route::kind_of;

/// Bỏ dấu tiếng Việt (và dấu Latin thường gặp), `đ` → `d`, chữ thường; gộp khoảng trắng.
pub fn fold(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        let base = match c {
            'à' | 'á' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ằ' | 'ắ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ầ' | 'ấ' | 'ẩ' | 'ẫ' | 'ậ' | 'ä' | 'å' => 'a',
            'è' | 'é' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ề' | 'ế' | 'ể' | 'ễ' | 'ệ' | 'ë' => 'e',
            'ì' | 'í' | 'ỉ' | 'ĩ' | 'ị' | 'ï' | 'î' => 'i',
            'ò' | 'ó' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ồ' | 'ố' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ờ' | 'ớ' | 'ở' | 'ỡ' | 'ợ' | 'ö' => 'o',
            'ù' | 'ú' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ừ' | 'ứ' | 'ử' | 'ữ' | 'ự' | 'ü' | 'û' => 'u',
            'ỳ' | 'ý' | 'ỷ' | 'ỹ' | 'ỵ' | 'ÿ' => 'y',
            'đ' => 'd',
            'ç' => 'c',
            'ñ' => 'n',
            // Dấu thanh dạng tổ hợp (chữ gõ kiểu NFD): bỏ.
            '\u{0300}'..='\u{036f}' => continue,
            c if c.is_whitespace() => ' ',
            c => c,
        };
        if base == ' ' && (out.is_empty() || out.ends_with(' ')) {
            continue;
        }
        out.push(base);
    }
    out.trim_end().to_owned()
}

/// Trạng thái đọc cần lọc.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadFilter {
    #[default]
    All,
    Unread,
    Read,
}

impl ReadFilter {
    pub fn parse(text: &str) -> Option<ReadFilter> {
        match text {
            "all" | "" => Some(ReadFilter::All),
            "unread" => Some(ReadFilter::Unread),
            "read" => Some(ReadFilter::Read),
            _ => None,
        }
    }
}

/// Điều kiện tìm của một danh sách.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    /// Chữ người dùng gõ (giữ nguyên để trả lại cho giao diện).
    pub text: String,
    /// Mã loại (`route::KINDS`), `None` = mọi loại.
    pub kind: Option<String>,
    pub read: ReadFilter,
}

pub const MAX_QUERY: usize = 200;

impl Query {
    /// Không lọc gì (giao diện hiện danh sách thường).
    pub fn is_empty(&self) -> bool {
        fold(&self.text).is_empty() && self.kind.is_none() && self.read == ReadFilter::All
    }

    fn tokens(&self) -> Vec<String> {
        fold(&self.text).split(' ').filter(|t| !t.is_empty()).map(str::to_owned).collect()
    }

    /// Một thông báo có khớp không.
    pub fn matches(&self, title: &str, body: &str, link: &str, read: bool) -> bool {
        match self.read {
            ReadFilter::Unread if read => return false,
            ReadFilter::Read if !read => return false,
            _ => {}
        }
        let (kind, label) = kind_of(link);
        if self.kind.as_deref().is_some_and(|wanted| wanted != kind) {
            return false;
        }
        let tokens = self.tokens();
        if tokens.is_empty() {
            return true;
        }
        let haystack = fold(&format!("{title} {body} {label}"));
        tokens.iter().all(|token| haystack.contains(token.as_str()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(text: &str) -> Query {
        Query { text: text.into(), kind: None, read: ReadFilter::All }
    }

    #[test]
    fn bo_dau_tieng_viet_va_gop_khoang_trang() {
        assert_eq!(fold("Nguyễn Văn Đức  ĐÃ DUYỆT"), "nguyen van duc da duyet");
        assert_eq!(fold("  Phiếu   chi\tsố 12 "), "phieu chi so 12");
        // Chữ gõ dạng tổ hợp (e + dấu sắc rời).
        assert_eq!(fold("Phie\u{0301}u"), "phieu");
        assert_eq!(fold(""), "");
    }

    #[test]
    fn tim_khong_dau_moi_tu_deu_phai_co() {
        let title = "Trần Thùy Uyên · Nhóm kế toán";
        assert!(q("uyen").matches(title, "Chị xem giúp em phiếu chi", "/dashboard#chat/1", false));
        assert!(q("ke toan phieu").matches(title, "Chị xem giúp em phiếu chi", "/dashboard#chat/1", false), "tiêu đề + nội dung");
        assert!(q("KẾ TOÁN").matches(title, "", "/dashboard#chat/1", false));
        assert!(!q("ke toan hop dong").matches(title, "Chị xem giúp em phiếu chi", "/dashboard#chat/1", false));
        assert!(q("   ").matches("bất kỳ", "", "/x", true), "chỉ khoảng trắng = không lọc chữ");
    }

    #[test]
    fn tim_theo_ten_loai_va_loc_loai() {
        let link = "/modules/hrm/approvals?request=1";
        assert!(q("nhan su").matches("Đơn nghỉ phép chờ duyệt", "", link, false), "tên loại cũng tìm được");
        let only_hrm = Query { text: String::new(), kind: Some("hrm".into()), read: ReadFilter::All };
        assert!(only_hrm.matches("x", "", link, false));
        assert!(!only_hrm.matches("x", "", "/modules/finance/payments/1", false));
        assert!(!only_hrm.is_empty());
    }

    #[test]
    fn loc_da_doc_chua_doc() {
        let unread = Query { text: String::new(), kind: None, read: ReadFilter::Unread };
        assert!(unread.matches("a", "", "/x", false));
        assert!(!unread.matches("a", "", "/x", true));
        let read = Query { read: ReadFilter::Read, ..Default::default() };
        assert!(read.matches("a", "", "/x", true) && !read.matches("a", "", "/x", false));
        assert!(Query::default().is_empty());
        assert_eq!(ReadFilter::parse("unread"), Some(ReadFilter::Unread));
        assert_eq!(ReadFilter::parse("x"), None);
    }
}
