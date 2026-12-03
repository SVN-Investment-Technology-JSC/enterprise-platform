//! Chuỗi bí mật (mã liên kết, khoá thiết bị) trong bộ nhớ: không in ra qua `Debug`/`Display`, ghi đè bằng số 0 khi giải phóng.
//! Chỉ là biện pháp "cố gắng tốt nhất": các bản sao tạm của thư viện mạng/hệ điều hành ngoài tầm kiểm soát.

use zeroize::Zeroizing;

pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: impl Into<String>) -> Secret {
        Secret(Zeroizing::new(value.into()))
    }

    /// Đọc giá trị (chỉ dùng để gửi đi hoặc lưu vào kho khoá).
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(***)")
    }
}

impl Clone for Secret {
    fn clone(&self) -> Secret {
        Secret::new(self.0.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn khong_lo_ra_qua_debug() {
        let secret = Secret::new("khoa-bi-mat-123456789");
        assert_eq!(format!("{secret:?}"), "Secret(***)");
        assert!(!format!("{:?}", Some(&secret)).contains("khoa"));
        assert_eq!(secret.expose(), "khoa-bi-mat-123456789");
        assert_eq!(secret.clone().expose(), secret.expose());
    }
}
