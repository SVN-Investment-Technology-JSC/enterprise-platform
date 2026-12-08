//! Kết nối thời gian thực tới máy chủ realtime: Socket.IO v4 trên websocket, xác thực bằng khoá thiết bị.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use crate::model::Notice;
use crate::protocol::{self, EnginePacket, SocketPacket};

/// Thông tin kết nối. KHÔNG có `Debug`: khoá thiết bị không được lọt vào nhật ký.
pub struct Connection {
    pub base_url: String,
    pub token: String,
    pub app_version: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// Đã xác thực xong (`session.ready`).
    Ready,
    Notice(Notice),
    /// Máy chủ gỡ các thông báo "cần xử lý" vì việc đã xong (`assistant.notice.removed`, dữ liệu `{ids, occurredAt}`): `ids` là `Notice.id` đã giao trước đó.
    NoticesRemoved(Vec<String>),
}

/// Danh sách `ids` của tin `assistant.notice.removed`: chỉ nhận chuỗi ngắn, tối đa 200 mục (dữ liệu từ xa, không tin cậy); sai dạng thì rỗng.
pub fn removed_ids(value: &Value) -> Vec<String> {
    value
        .get("ids")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 64).take(200).map(str::to_owned).collect())
        .unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEnd {
    /// Mất kết nối; `ready` cho biết đã xác thực xong lần này chưa.
    Closed { ready: bool, why: String },
    /// Server báo máy bị gỡ (`assistant.revoked`).
    Revoked(String),
    /// Server từ chối khoá thiết bị.
    Rejected(String),
    /// Người dùng dừng.
    Stopped,
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Dư thêm ngoài `pingInterval + pingTimeout` trước khi coi là đứt.
const IDLE_MARGIN: Duration = Duration::from_secs(5);

/// Chạy MỘT phiên kết nối tới khi kết thúc. `on_event` được gọi cho mỗi sự kiện hữu ích.
pub async fn run_session(conn: &Connection, on_event: &mut (dyn FnMut(Event) + Send), stop: &mut watch::Receiver<bool>) -> SessionEnd {
    let Some(url) = protocol::websocket_url(&conn.base_url) else {
        return SessionEnd::Closed { ready: false, why: "địa chỉ máy chủ không hợp lệ".into() };
    };
    let mut request = match url.into_client_request() {
        Ok(request) => request,
        Err(error) => return SessionEnd::Closed { ready: false, why: error.to_string() },
    };
    if let Ok(agent) = format!("SVN-ERP-Assistant/{}", conn.app_version).parse() {
        request.headers_mut().insert("User-Agent", agent);
    }
    // Máy chủ realtime kiểm lượt nâng cấp websocket TRƯỚC khi nhận gói `connect`: trình duyệt có Origin + cookie, trợ lý không có
    // hai thứ đó nên mang khoá thiết bị ở đây (docs/desktop-assistant.md mục 2). Khoá cũng vẫn gửi trong gói `connect`.
    if let Ok(mut bearer) = format!("Bearer {}", conn.token).parse::<tokio_tungstenite::tungstenite::http::HeaderValue>() {
        bearer.set_sensitive(true);
        request.headers_mut().insert("Authorization", bearer);
    }
    let mut ws = match timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(request)).await {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(error)) => return SessionEnd::Closed { ready: false, why: format!("không mở được kết nối: {error}") },
        Err(_) => return SessionEnd::Closed { ready: false, why: "hết thời gian chờ kết nối".into() },
    };

    let mut idle = CONNECT_TIMEOUT;
    let mut ready = false;
    loop {
        let next = tokio::select! {
            _ = stop.changed() => {
                if *stop.borrow() {
                    let _ = ws.send(Message::Text(protocol::ENGINE_CLOSE.into())).await;
                    let _ = ws.close(None).await;
                    return SessionEnd::Stopped;
                }
                continue;
            }
            next = timeout(idle, ws.next()) => next,
        };
        let frame = match next {
            Err(_) => return SessionEnd::Closed { ready, why: "máy chủ không phản hồi".into() },
            Ok(None) => return SessionEnd::Closed { ready, why: "máy chủ đã đóng kết nối".into() },
            Ok(Some(Err(error))) => return SessionEnd::Closed { ready, why: error.to_string() },
            Ok(Some(Ok(frame))) => frame,
        };
        let text = match frame {
            Message::Text(text) => text,
            Message::Close(_) => return SessionEnd::Closed { ready, why: "máy chủ đã đóng kết nối".into() },
            _ => continue,
        };
        let Ok(packet) = protocol::parse_engine(text.as_str()) else { continue };
        match packet {
            EnginePacket::Open(info) => {
                idle = Duration::from_millis(info.ping_interval_ms + info.ping_timeout_ms) + IDLE_MARGIN;
                let auth = json!({ "deviceToken": conn.token, "kind": "assistant", "appVersion": conn.app_version });
                if ws.send(Message::Text(protocol::encode_connect(&auth).into())).await.is_err() {
                    return SessionEnd::Closed { ready, why: "không gửi được yêu cầu xác thực".into() };
                }
            }
            EnginePacket::Ping(_) => {
                if ws.send(Message::Text(protocol::PONG.into())).await.is_err() {
                    return SessionEnd::Closed { ready, why: "không phản hồi được ping".into() };
                }
            }
            EnginePacket::Close => return SessionEnd::Closed { ready, why: "máy chủ đã đóng kết nối".into() },
            EnginePacket::Message(message) => match protocol::parse_socket(&message) {
                Ok(SocketPacket::Event { name, args, .. }) => match name.as_str() {
                    "session.ready" => {
                        ready = true;
                        on_event(Event::Ready);
                    }
                    "assistant.notice" => {
                        if let Some(notice) = args.first().and_then(Notice::from_value) {
                            on_event(Event::Notice(notice));
                        }
                    }
                    "assistant.notice.removed" => {
                        let ids = args.first().map(removed_ids).unwrap_or_default();
                        if !ids.is_empty() {
                            on_event(Event::NoticesRemoved(ids));
                        }
                    }
                    "assistant.revoked" => {
                        let reason = args.first().and_then(|v| v.get("reason")).and_then(Value::as_str).unwrap_or("").chars().take(200).collect();
                        return SessionEnd::Revoked(reason);
                    }
                    _ => {}
                },
                Ok(SocketPacket::ConnectError { message, data }) => {
                    return if protocol::is_auth_rejection(&message, data.as_ref()) {
                        SessionEnd::Rejected(message.chars().take(200).collect())
                    } else {
                        SessionEnd::Closed { ready, why: format!("máy chủ từ chối kết nối: {message}") }
                    };
                }
                Ok(SocketPacket::Disconnect) => return SessionEnd::Closed { ready, why: "máy chủ ngắt kết nối".into() },
                _ => {}
            },
            _ => {}
        }
    }
}

/// Thời gian chờ nối lại: 1s, 2s, 4s... tối đa 60s, giảm ngẫu nhiên tới một nửa để nhiều máy không nối cùng lúc.
#[derive(Debug, Default)]
pub struct Backoff {
    attempt: u32,
}

/// Chờ nối lại tối đa 30 giây (và nối lại ngay khi máy thức dậy / có mạng lại, xem `Command::Reconnect`).
pub const BACKOFF_MAX_MS: u64 = 30_000;

impl Backoff {
    /// `random` trong [0, 1).
    pub fn next_delay_ms(&mut self, random: f64) -> u64 {
        let base = (1_000u64 << self.attempt.min(6)).min(BACKOFF_MAX_MS);
        self.attempt = self.attempt.saturating_add(1);
        let factor = 0.5 + 0.5 * random.clamp(0.0, 0.999_999);
        (base as f64 * factor) as u64
    }

    pub fn reset(&mut self) {
        self.attempt = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doc_danh_sach_id_thong_bao_bi_go() {
        let ids = removed_ids(&serde_json::json!({ "ids": ["a", "b", "", 5, null], "occurredAt": "2026-12-09T00:00:00Z" }));
        assert_eq!(ids, vec!["a".to_owned(), "b".to_owned()], "bỏ chuỗi rỗng và giá trị không phải chuỗi");
        assert!(removed_ids(&serde_json::json!({})).is_empty());
        assert!(removed_ids(&serde_json::json!({ "ids": "a" })).is_empty());
        let long = "x".repeat(65);
        assert!(removed_ids(&serde_json::json!({ "ids": [long] })).is_empty(), "id quá dài bị bỏ");
        let many: Vec<String> = (0..500).map(|i| format!("id{i}")).collect();
        assert_eq!(removed_ids(&serde_json::json!({ "ids": many })).len(), 200, "tối đa 200 mục");
    }

    #[test]
    fn nho_cho_tang_dan_va_khong_vuot_30_giay() {
        let mut backoff = Backoff::default();
        let tops: Vec<u64> = (0..10).map(|_| backoff.next_delay_ms(0.999)).collect();
        assert_eq!(&tops[..4], &[999, 1999, 3998, 7996]);
        assert!(tops.iter().all(|d| *d <= BACKOFF_MAX_MS));
        assert!(tops[5..].iter().all(|d| *d >= 29_000), "chạm trần 30 giây");
    }

    #[test]
    fn do_lech_ngau_nhien_chi_giam_toi_mot_nua() {
        for step in 0..8 {
            let mut low = Backoff::default();
            let mut high = Backoff::default();
            let (mut a, mut b) = (0, 0);
            for _ in 0..=step {
                a = low.next_delay_ms(0.0);
                b = high.next_delay_ms(0.999);
            }
            assert!(a * 2 >= b.saturating_sub(2), "{a} {b}");
            assert!(a < b);
        }
    }

    #[test]
    fn dat_lai_thi_ve_1_giay() {
        let mut backoff = Backoff::default();
        for _ in 0..5 {
            backoff.next_delay_ms(0.5);
        }
        backoff.reset();
        assert!((500..=1000).contains(&backoff.next_delay_ms(0.5)));
    }
}
