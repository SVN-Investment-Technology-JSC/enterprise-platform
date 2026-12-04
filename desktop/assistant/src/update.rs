//! Tự cập nhật (hợp đồng mục 5e): đọc `latest.json` (dữ liệu từ xa, không tin cậy), so phiên bản, kiểm SHA-256 của bộ cài tải về.

use std::time::Duration;

use serde_json::Value;

use crate::install::{is_newer, parse_version};

/// Bộ cài lớn hơn mức này thì bỏ (app thật khoảng 4–6 MB).
pub const MAX_INSTALLER: u64 = 64 * 1024 * 1024;
/// Tên tệp tạm của bộ cài tải về, cạnh bản đã cài.
pub const UPDATE_FILE: &str = "erp-assistant.update.exe";
/// Chỉ cập nhật khi người dùng rảnh (không gõ/bấm) ít nhất chừng này (cài xong trợ lý tự mở lại, mất vài giây).
pub const IDLE_BEFORE_UPDATE: Duration = Duration::from_secs(60);

/// Lịch kiểm: sau khi mở app `first_delay`, rồi mỗi `interval`; chờ rảnh thì hỏi lại mỗi `idle_poll`. Kiểm dày (5 phút) để bản mới
/// tới máy gần như ngay: `latest.json` chỉ vài chục byte và máy chủ giữ nó trong bộ nhớ, không gọi GitHub mỗi lần.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpdateTiming {
    pub enabled: bool,
    pub first_delay: Duration,
    pub interval: Duration,
    pub idle_poll: Duration,
    pub idle_needed: Duration,
}

impl Default for UpdateTiming {
    fn default() -> Self {
        UpdateTiming {
            enabled: true,
            first_delay: Duration::from_secs(15),
            interval: Duration::from_secs(5 * 60),
            idle_poll: Duration::from_secs(15),
            idle_needed: IDLE_BEFORE_UPDATE,
        }
    }
}

impl UpdateTiming {
    pub fn disabled() -> UpdateTiming {
        UpdateTiming { enabled: false, ..UpdateTiming::default() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Latest {
    pub version: String,
    /// 64 ký tự hex chữ thường.
    pub sha256: String,
    pub size: Option<u64>,
}

/// Đọc `latest.json`. Thiếu/sai phiên bản hoặc mã băm thì `None`.
pub fn parse_latest(value: &Value) -> Option<Latest> {
    let version = value.get("version")?.as_str()?.trim();
    if version.len() > 32 || parse_version(version).is_none() {
        return None;
    }
    let sha256 = value.get("sha256")?.as_str()?.trim().to_ascii_lowercase();
    if sha256.len() != 64 || !sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let size = match value.get("size") {
        None | Some(Value::Null) => None,
        Some(size) => Some(size.as_u64().filter(|n| *n > 0 && *n <= MAX_INSTALLER)?),
    };
    Some(Latest { version: version.to_owned(), sha256, size })
}

/// Có bản mới hơn bản đang chạy không (so `major.minor.patch`). Bản đang chạy không đọc được số thì không tự cập nhật.
pub fn should_update(current: &str, latest: &Latest) -> bool {
    parse_version(current).is_some() && is_newer(&latest.version, current)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerifyError {
    Size { expected: u64, got: u64 },
    Hash,
    Empty,
}

impl std::fmt::Display for VerifyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VerifyError::Size { expected, got } => write!(f, "sai cỡ tệp (cần {expected}, nhận {got})"),
            VerifyError::Hash => write!(f, "sai mã SHA-256"),
            VerifyError::Empty => write!(f, "tệp rỗng"),
        }
    }
}

/// Kiểm bộ cài tải về khớp `latest.json` (cỡ nếu có, và SHA-256).
pub fn verify(bytes: &[u8], latest: &Latest) -> Result<(), VerifyError> {
    if bytes.is_empty() {
        return Err(VerifyError::Empty);
    }
    if let Some(expected) = latest.size {
        if expected != bytes.len() as u64 {
            return Err(VerifyError::Size { expected, got: bytes.len() as u64 });
        }
    }
    if sha256_hex(bytes) != latest.sha256 {
        return Err(VerifyError::Hash);
    }
    Ok(())
}

/// Tham số chạy bộ cài mới: cài im lặng, đè bản cũ (bản cũ được yêu cầu thoát), rồi chạy lại bản đã cài.
pub fn installer_args() -> Vec<String> {
    vec!["--install".into(), "--silent".into(), "--update".into()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn doc_latest_json() {
        let hash = sha256_hex(b"abc");
        assert_eq!(hash, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let latest = parse_latest(&json!({"version": "0.3.57", "sha256": hash.to_uppercase(), "size": 3, "publishedAt": "2026-12-03T00:00:00Z"})).unwrap();
        assert_eq!(latest, Latest { version: "0.3.57".into(), sha256: hash.clone(), size: Some(3) });
        assert_eq!(parse_latest(&json!({"version": "0.3.57", "sha256": hash})).unwrap().size, None);
        for bad in [
            json!({}),
            json!({"version": "x", "sha256": hash}),
            json!({"version": "0.3.57"}),
            json!({"version": "0.3.57", "sha256": "abc"}),
            json!({"version": "0.3.57", "sha256": "z".repeat(64)}),
            json!({"version": "0.3.57", "sha256": hash, "size": -1}),
            json!({"version": "0.3.57", "sha256": hash, "size": 999_999_999_999u64}),
            json!("0.3.57"),
        ] {
            assert_eq!(parse_latest(&bad), None, "{bad}");
        }
    }

    #[test]
    fn kiem_ban_moi_day_de_toi_may_gan_nhu_ngay() {
        let timing = UpdateTiming::default();
        assert!(timing.enabled);
        assert!(timing.first_delay <= Duration::from_secs(30));
        assert!(timing.interval <= Duration::from_secs(10 * 60), "không chờ hàng giờ mới thấy bản mới");
        assert_eq!(timing.idle_needed, Duration::from_secs(60));
    }

    #[test]
    fn chi_cap_nhat_khi_ban_moi_hon() {
        let latest = |v: &str| Latest { version: v.into(), sha256: "0".repeat(64), size: None };
        assert!(should_update("0.2.9", &latest("0.2.10")));
        assert!(should_update("0.2.57", &latest("0.3.1")));
        assert!(!should_update("0.3.1", &latest("0.3.1")));
        assert!(!should_update("0.3.2", &latest("0.3.1")), "không hạ cấp");
        assert!(!should_update("hong", &latest("9.9.9")));
    }

    #[test]
    fn kiem_co_va_ma_bam() {
        let bytes = b"MZ fake installer";
        let ok = Latest { version: "1.0.0".into(), sha256: sha256_hex(bytes), size: Some(bytes.len() as u64) };
        assert_eq!(verify(bytes, &ok), Ok(()));
        assert_eq!(verify(b"MZ fake installeR", &ok), Err(VerifyError::Hash));
        assert_eq!(verify(b"MZ", &ok), Err(VerifyError::Size { expected: bytes.len() as u64, got: 2 }));
        assert_eq!(verify(b"", &ok), Err(VerifyError::Empty));
        assert_eq!(installer_args(), vec!["--install", "--silent", "--update"]);
    }
}
