//! Gọi HTTP tới server (đồng bộ, chạy trong luồng riêng): liên kết máy và bù thông báo bỏ lỡ. Không bao giờ ghi
//! `deviceCode` hay `deviceToken` vào thông báo lỗi.

use std::time::Duration;

use serde_json::{json, Value};

use crate::model::{valid_link, Category, Notice, APP_VERSION};
use crate::secret::Secret;
use crate::update::{parse_latest, Latest};

/// Số mã tối đa mỗi lần báo đã đọc / hỏi trạng thái (khớp `STATE_LIMIT` của server).
pub const STATE_BATCH: usize = 200;

/// Trạng thái server của các mục máy đang giữ.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NoticeState {
    pub read: Vec<String>,
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkRequest {
    pub device_code: String,
    pub user_code: String,
    /// `verifyPath` của server (đường dẫn tương đối); chấp nhận `verifyUrl` cũ nếu không có.
    pub verify: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PollResult {
    Pending,
    Approved { device_token: String, user_name: String, user_id: Option<String> },
    Denied,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    /// 401/403: token không còn hiệu lực.
    Unauthorized,
    /// Mạng, DNS, TLS, hết thời gian.
    Network(String),
    Server(u16),
    /// Phản hồi không đúng hợp đồng.
    Invalid(String),
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::Unauthorized => f.write_str("máy chủ từ chối khoá của máy này"),
            ApiError::Network(why) => write!(f, "không kết nối được máy chủ ({why})"),
            ApiError::Server(code) => write!(f, "máy chủ trả lỗi {code}"),
            ApiError::Invalid(why) => write!(f, "phản hồi không hợp lệ ({why})"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoticePage {
    pub items: Vec<Notice>,
    pub has_more: bool,
}

/// Bản phát hành cố định trên GitHub (cùng nơi máy chủ ERP đọc `latest.json`): đọc thẳng để khỏi chờ bộ nhớ đệm của máy chủ.
const GITHUB_LATEST_URL: &str = "https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/download/desktop-assistant-latest/latest.json";
const GITHUB_INSTALLER_URL: &str = "https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/download/desktop-assistant-latest/erp-assistant.exe";

#[derive(Clone)]
pub struct Api {
    base: String,
    agent: ureq::Agent,
    /// Hệ điều hành gửi kèm khi liên kết (`os`), vd `windows 11 (23H2, build 22631)`.
    os: String,
}

fn clamp(value: Option<u64>, default: u64, min: u64, max: u64) -> u64 {
    value.unwrap_or(default).clamp(min, max)
}

fn short_text(value: Option<&Value>, max: usize) -> String {
    value.and_then(Value::as_str).unwrap_or("").chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_owned()
}

/// Mã hoá phần trăm cho giá trị tham số truy vấn.
pub fn percent_encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

impl Api {
    pub fn new(base: &str) -> Api {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .http_status_as_error(false)
            .user_agent(format!("SVN-ERP-Assistant/{APP_VERSION}"))
            .build()
            .into();
        Api { base: base.trim_end_matches('/').to_owned(), agent, os: "windows".to_owned() }
    }

    pub fn with_os(mut self, os: &str) -> Api {
        let os: String = os.chars().filter(|c| !c.is_control()).take(80).collect();
        if !os.trim().is_empty() {
            self.os = os.trim().to_owned();
        }
        self
    }

    fn read(mut response: ureq::http::Response<ureq::Body>) -> Result<(u16, Value), ApiError> {
        let status = response.status().as_u16();
        let value = response.body_mut().read_json::<Value>().unwrap_or(Value::Null);
        Ok((status, value))
    }

    fn map_status(status: u16) -> Option<ApiError> {
        match status {
            200..=299 => None,
            401 | 403 => Some(ApiError::Unauthorized),
            other => Some(ApiError::Server(other)),
        }
    }

    /// `POST /api/auth/v1/desktop/link-requests`
    pub fn request_link(&self, device_name: &str) -> Result<LinkRequest, ApiError> {
        let url = format!("{}/api/auth/v1/desktop/link-requests", self.base);
        let body = json!({ "deviceName": device_name.chars().take(100).collect::<String>(), "appVersion": APP_VERSION, "os": self.os });
        let response = self.agent.post(&url).send_json(&body).map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        let device_code = short_text(value.get("deviceCode"), 512);
        let user_code = short_text(value.get("userCode"), 32);
        if device_code.is_empty() || user_code.is_empty() {
            return Err(ApiError::Invalid("thiếu mã liên kết".into()));
        }
        Ok(LinkRequest {
            device_code,
            user_code,
            verify: {
                let path = short_text(value.get("verifyPath"), 300);
                if path.is_empty() { short_text(value.get("verifyUrl"), 300) } else { path }
            },
            expires_in: clamp(value.get("expiresIn").and_then(Value::as_u64), 600, 60, 1800),
            interval: clamp(value.get("interval").and_then(Value::as_u64), 3, 1, 15),
        })
    }

    /// `POST /api/auth/v1/desktop/link-requests/token`
    pub fn poll_link(&self, device_code: &str, device_name: &str) -> Result<PollResult, ApiError> {
        let url = format!("{}/api/auth/v1/desktop/link-requests/token", self.base);
        let body = json!({
            "deviceCode": device_code,
            "deviceName": device_name.chars().take(100).collect::<String>(),
            "appVersion": APP_VERSION,
            "os": self.os,
        });
        let response = self.agent.post(&url).send_json(&body).map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if status == 410 {
            return Ok(PollResult::Expired);
        }
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        match value.get("status").and_then(Value::as_str) {
            Some("pending") => Ok(PollResult::Pending),
            Some("denied") => Ok(PollResult::Denied),
            Some("expired") => Ok(PollResult::Expired),
            Some("approved") => {
                let token = value.get("deviceToken").and_then(Value::as_str).unwrap_or("");
                if token.is_empty() || token.len() > 4096 || token.chars().any(char::is_whitespace) {
                    return Err(ApiError::Invalid("thiếu khoá thiết bị".into()));
                }
                let user_id = Some(short_text(value.get("userId"), 100)).filter(|id| !id.is_empty() && !id.chars().any(char::is_whitespace));
                Ok(PollResult::Approved { device_token: token.to_owned(), user_name: short_text(value.get("userName"), 120), user_id })
            }
            _ => Err(ApiError::Invalid("trạng thái liên kết lạ".into())),
        }
    }

    /// `DELETE /api/auth/v1/desktop/devices/self` (Bearer khoá thiết bị): máy tự gỡ chính nó khỏi tài khoản.
    /// 204 = đã gỡ; 401 = khoá sai/đã gỡ (coi như xong, trả `Unauthorized`). Thời gian chờ ngắn (5 giây).
    pub fn revoke_self(&self, device_token: &str) -> Result<(), ApiError> {
        let url = format!("{}/api/auth/v1/desktop/devices/self", self.base);
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(5)))
            .http_status_as_error(false)
            .user_agent(format!("SVN-ERP-Assistant/{APP_VERSION}"))
            .build()
            .into();
        let response = agent
            .delete(&url)
            .header("Authorization", format!("Bearer {device_token}"))
            .call()
            .map_err(|e| ApiError::Network(e.to_string()))?;
        match Self::map_status(response.status().as_u16()) {
            None => Ok(()),
            Some(error) => Err(error),
        }
    }

    /// `POST /api/auth/v1/desktop/link-codes/describe` `{deviceCode}` → tài khoản mà mã sẽ gắn máy vào, KHÔNG tiêu thụ mã. Server chưa có
    /// endpoint (404...) hoặc lỗi → `None` (app hỏi xác nhận với "tài khoản mới").
    pub fn describe_code(&self, device_code: &str) -> Option<crate::account::CodeOwner> {
        let url = format!("{}/api/auth/v1/desktop/link-codes/describe", self.base);
        // Hộp hỏi đã hiện sẵn; chỉ chờ tên tài khoản tối đa 3 giây.
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(3)))
            .http_status_as_error(false)
            .user_agent(format!("SVN-ERP-Assistant/{APP_VERSION}"))
            .build()
            .into();
        let response = agent.post(&url).send_json(&json!({ "deviceCode": device_code })).ok()?;
        let (status, value) = Self::read(response).ok()?;
        if !(200..300).contains(&status) {
            return None;
        }
        let text = |key: &str, max: usize| Some(short_text(value.get(key), max)).filter(|t| !t.is_empty());
        let owner = crate::account::CodeOwner { user_id: text("userId", 100).filter(|id| !id.chars().any(char::is_whitespace)), user_name: text("userName", 120) };
        (owner.user_id.is_some() || owner.user_name.is_some()).then_some(owner)
    }

    /// `POST /api/auth/v1/desktop/web-session` (Bearer khoá thiết bị, `{next}`) → địa chỉ TUYỆT ĐỐI để WebView chat mở (đổi mã dùng một
    /// lần lấy cookie phiên web). Server chỉ được trả đường dẫn đổi mã của chính ERP; địa chỉ chứa mã nên nằm trong `Secret`.
    pub fn web_session(&self, device_token: &str, next: &str) -> Result<Secret, ApiError> {
        let url = format!("{}/api/auth/v1/desktop/web-session", self.base);
        let response = self
            .agent
            .post(&url)
            .header("Authorization", format!("Bearer {device_token}"))
            .send_json(&json!({ "next": next }))
            .map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        let path = value.get("url").and_then(Value::as_str).unwrap_or("");
        if !path.starts_with("/api/auth/v1/desktop/web-session/redeem?") || !valid_link(path) || path.chars().any(char::is_whitespace) {
            return Err(ApiError::Invalid("địa chỉ phiên web không đúng hợp đồng".into()));
        }
        Ok(Secret::new(format!("{}{path}", self.base)))
    }

    /// `GET /api/auth/v1/desktop/latest` → bản phát hành mới nhất (503: chưa có).
    pub fn latest(&self) -> Result<Latest, ApiError> {
        let url = format!("{}/api/auth/v1/desktop/latest", self.base);
        let response = self.agent.get(&url).call().map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        parse_latest(&value).ok_or_else(|| ApiError::Invalid("latest.json sai dạng".into()))
    }

    /// `latest.json` của bản phát hành đọc THẲNG từ GitHub (không qua bộ nhớ đệm 10 phút của máy chủ ERP): bản mới tới máy nhanh hơn. Lỗi mạng/sai dạng thì `Err`,
    /// người gọi bỏ qua và dùng kết quả của máy chủ. Chỉ nhận đúng dạng (`parse_latest`: phiên bản + SHA-256); bộ cài tải về vẫn được kiểm SHA-256 này.
    pub fn latest_direct(&self) -> Result<Latest, ApiError> {
        // Chỉ khi trợ lý trỏ vào ERP thật: bản thử/máy chủ khác (và kiểm thử) không được kéo bản phát hành của ERP thật.
        if self.base.trim_end_matches('/') != crate::model::DEFAULT_BASE_URL.trim_end_matches('/') {
            return Err(ApiError::Invalid("không dùng nguồn trực tiếp cho máy chủ khác".into()));
        }
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false)
            .user_agent(format!("SVN-ERP-Assistant/{APP_VERSION}"))
            .build()
            .into();
        let response = agent.get(GITHUB_LATEST_URL).call().map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        parse_latest(&value).ok_or_else(|| ApiError::Invalid("latest.json (GitHub) sai dạng".into()))
    }

    /// `GET /api/auth/v1/desktop/installer` (không mã): bộ cài chung, tối đa `max` byte.
    pub fn installer(&self, max: u64) -> Result<Vec<u8>, ApiError> {
        let url = format!("{}/api/auth/v1/desktop/installer", self.base);
        self.download_installer(&url, max)
    }

    /// Bộ cài lấy thẳng từ GitHub Release (khi `latest_direct` thấy bản mới hơn máy chủ).
    pub fn installer_direct(&self, max: u64) -> Result<Vec<u8>, ApiError> {
        self.download_installer(GITHUB_INSTALLER_URL, max)
    }

    fn download_installer(&self, url: &str, max: u64) -> Result<Vec<u8>, ApiError> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(600)))
            .http_status_as_error(false)
            .user_agent(format!("SVN-ERP-Assistant/{APP_VERSION}"))
            .build()
            .into();
        let mut response = agent.get(url).call().map_err(|e| ApiError::Network(e.to_string()))?;
        if let Some(error) = Self::map_status(response.status().as_u16()) {
            return Err(error);
        }
        response.body_mut().with_config().limit(max).read_to_vec().map_err(|e| ApiError::Network(e.to_string()))
    }

    fn get_notices(&self, device_token: &str, url: &str) -> Result<NoticePage, ApiError> {
        let response = self
            .agent
            .get(url)
            .header("Authorization", format!("Bearer {device_token}"))
            .call()
            .map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        let items = value.get("items").and_then(Value::as_array).ok_or_else(|| ApiError::Invalid("thiếu danh sách".into()))?;
        let items = items
            .iter()
            .filter_map(Notice::from_value)
            .map(|mut notice| {
                // Hợp đồng: mục bỏ lỡ và mục cũ tải thêm không bao giờ báo từng cái.
                notice.alert = false;
                notice
            })
            .take(100)
            .collect();
        Ok(NoticePage { items, has_more: value.get("hasMore").and_then(Value::as_bool).unwrap_or(false) })
    }

    /// `GET /api/realtime/v1/desktop/notices?after=<id>&limit=<n>` (bù thông báo bỏ lỡ, cũ → mới)
    pub fn notices(&self, device_token: &str, after: Option<&str>, limit: u32) -> Result<NoticePage, ApiError> {
        let mut url = format!("{}/api/realtime/v1/desktop/notices?limit={}", self.base, limit.clamp(1, 100));
        if let Some(after) = after {
            url.push_str("&after=");
            url.push_str(&percent_encode(after));
        }
        self.get_notices(device_token, &url)
    }

    /// `POST …/notices/read` `{ids}` hoặc `{category}`: báo server các mục đã đọc trong trợ lý (đọc rồi thì lần mở sau không hiện lại là chưa đọc).
    pub fn mark_read(&self, device_token: &str, ids: &[String], category: Option<Category>) -> Result<(), ApiError> {
        let url = format!("{}/api/realtime/v1/desktop/notices/read", self.base);
        let body = match category {
            Some(category) => json!({ "category": category.as_str() }),
            None => json!({ "ids": ids.iter().take(STATE_BATCH).collect::<Vec<_>>() }),
        };
        let response = self
            .agent
            .post(&url)
            .header("Authorization", format!("Bearer {device_token}"))
            .send_json(&body)
            .map_err(|e| ApiError::Network(e.to_string()))?;
        match Self::map_status(response.status().as_u16()) {
            None => Ok(()),
            Some(error) => Err(error),
        }
    }

    /// `POST …/notices/state` `{ids}` (tối đa `STATE_BATCH` mã) → mục server coi là đã đọc và mục không còn trong hộp (đã gỡ).
    pub fn notices_state(&self, device_token: &str, ids: &[String]) -> Result<NoticeState, ApiError> {
        let url = format!("{}/api/realtime/v1/desktop/notices/state", self.base);
        let response = self
            .agent
            .post(&url)
            .header("Authorization", format!("Bearer {device_token}"))
            .send_json(&json!({ "ids": ids.iter().take(STATE_BATCH).collect::<Vec<_>>() }))
            .map_err(|e| ApiError::Network(e.to_string()))?;
        let (status, value) = Self::read(response)?;
        if let Some(error) = Self::map_status(status) {
            return Err(error);
        }
        let list = |key: &str| -> Vec<String> {
            value
                .get(key)
                .and_then(Value::as_array)
                .map(|items| items.iter().filter_map(Value::as_str).take(STATE_BATCH).map(str::to_owned).collect())
                .unwrap_or_default()
        };
        Ok(NoticeState { read: list("read"), removed: list("removed") })
    }

    /// `GET …/notices?before=<id>&category=<mục>&limit=<n>`: trang CŨ HƠN của một mục (cũ → mới); `has_more` = còn cũ hơn nữa.
    pub fn notices_older(&self, device_token: &str, before: Option<&str>, category: Category, limit: u32) -> Result<NoticePage, ApiError> {
        let mut url = format!("{}/api/realtime/v1/desktop/notices?category={}&limit={}", self.base, category.as_str(), limit.clamp(1, 100));
        if let Some(before) = before {
            url.push_str("&before=");
            url.push_str(&percent_encode(before));
        }
        self.get_notices(device_token, &url)
    }
}

/// Chọn mục thông báo để tóm tắt: chỉ đếm mục có mục đang bật.
pub fn count_enabled(items: &[Notice], enabled: impl Fn(Category) -> bool) -> usize {
    items.iter().filter(|notice| enabled(notice.category)).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ma_hoa_phan_tram_giu_ky_tu_an_toan() {
        assert_eq!(percent_encode("abc-123_x.y~"), "abc-123_x.y~");
        assert_eq!(percent_encode("a b&c=d/é"), "a%20b%26c%3Dd%2F%C3%A9");
    }

    #[test]
    fn loi_khong_chua_khoa() {
        let shown = ApiError::Network("dns lỗi".into()).to_string();
        assert!(shown.contains("dns lỗi"));
        assert!(!ApiError::Unauthorized.to_string().to_lowercase().contains("bearer"));
    }

    #[test]
    fn kep_gia_tri_thoi_gian_cua_server() {
        assert_eq!(clamp(Some(1), 3, 1, 15), 1);
        assert_eq!(clamp(Some(9999), 600, 60, 1800), 1800);
        assert_eq!(clamp(None, 3, 1, 15), 3);
        assert_eq!(clamp(Some(0), 3, 1, 15), 1);
    }
}
