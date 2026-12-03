//! Giao thức Engine.IO v4 + Socket.IO v4 tối thiểu, chỉ phần trợ lý cần (websocket, namespace mặc định, không nhị phân).
//!
//! Khung văn bản của websocket là một gói Engine.IO: ký tự đầu là loại (`0` open, `1` close, `2` ping, `3` pong, `4` message,
//! `5` upgrade, `6` noop). Gói `4` mang một gói Socket.IO: `0` CONNECT, `1` DISCONNECT, `2` EVENT, `3` ACK, `4` CONNECT_ERROR,
//! `5`/`6` nhị phân (bỏ qua).

use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenInfo {
    pub sid: String,
    pub ping_interval_ms: u64,
    pub ping_timeout_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnginePacket {
    Open(OpenInfo),
    Close,
    Ping(String),
    Pong(String),
    Message(String),
    Upgrade,
    Noop,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SocketPacket {
    Connect { sid: Option<String> },
    Disconnect,
    /// `args` là các đối số sau tên sự kiện.
    Event { name: String, args: Vec<Value>, ack_id: Option<u64> },
    Ack,
    ConnectError { message: String, data: Option<Value> },
    /// Gói nhị phân hoặc loại lạ: bỏ qua.
    Ignored,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtocolError(pub String);

impl std::fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn err<T>(message: impl Into<String>) -> Result<T, ProtocolError> {
    Err(ProtocolError(message.into()))
}

pub fn parse_engine(text: &str) -> Result<EnginePacket, ProtocolError> {
    let mut chars = text.chars();
    let Some(kind) = chars.next() else { return err("gói rỗng") };
    let rest = chars.as_str();
    Ok(match kind {
        '0' => {
            let value: Value = serde_json::from_str(rest).map_err(|e| ProtocolError(format!("gói open hỏng: {e}")))?;
            let sid = value.get("sid").and_then(Value::as_str).unwrap_or_default().to_owned();
            let ping_interval_ms = value.get("pingInterval").and_then(Value::as_u64).unwrap_or(25_000);
            let ping_timeout_ms = value.get("pingTimeout").and_then(Value::as_u64).unwrap_or(20_000);
            EnginePacket::Open(OpenInfo { sid, ping_interval_ms, ping_timeout_ms })
        }
        '1' => EnginePacket::Close,
        '2' => EnginePacket::Ping(rest.to_owned()),
        '3' => EnginePacket::Pong(rest.to_owned()),
        '4' => EnginePacket::Message(rest.to_owned()),
        '5' => EnginePacket::Upgrade,
        '6' => EnginePacket::Noop,
        other => return err(format!("loại gói Engine.IO lạ: {other:?}")),
    })
}

/// Bỏ phần namespace `/ten,` ở đầu (nếu có) và trả phần còn lại.
fn strip_namespace(rest: &str) -> &str {
    if rest.starts_with('/') {
        match rest.find(',') {
            Some(comma) => &rest[comma + 1..],
            None => "",
        }
    } else {
        rest
    }
}

pub fn parse_socket(message: &str) -> Result<SocketPacket, ProtocolError> {
    let mut chars = message.chars();
    let Some(kind) = chars.next() else { return err("gói Socket.IO rỗng") };
    let rest = chars.as_str();
    match kind {
        '0' => {
            let payload = strip_namespace(rest);
            let sid = serde_json::from_str::<Value>(payload).ok().and_then(|v| v.get("sid").and_then(Value::as_str).map(str::to_owned));
            Ok(SocketPacket::Connect { sid })
        }
        '1' => Ok(SocketPacket::Disconnect),
        '2' | '3' => {
            let payload = strip_namespace(rest);
            let digits = payload.chars().take_while(char::is_ascii_digit).count();
            let ack_id = if digits > 0 { payload[..digits].parse::<u64>().ok() } else { None };
            let json = &payload[digits..];
            if kind == '3' {
                return Ok(SocketPacket::Ack);
            }
            let value: Value = serde_json::from_str(json).map_err(|e| ProtocolError(format!("gói sự kiện hỏng: {e}")))?;
            let Value::Array(mut items) = value else { return err("gói sự kiện không phải mảng") };
            if items.is_empty() {
                return err("gói sự kiện không có tên");
            }
            let Value::String(name) = items.remove(0) else { return err("tên sự kiện không phải chuỗi") };
            Ok(SocketPacket::Event { name, args: items, ack_id })
        }
        '4' => {
            let payload = strip_namespace(rest);
            let value: Value = serde_json::from_str(payload).unwrap_or(Value::Null);
            let message = value.get("message").and_then(Value::as_str).unwrap_or_default().to_owned();
            let data = value.get("data").cloned();
            Ok(SocketPacket::ConnectError { message, data })
        }
        '5' | '6' => Ok(SocketPacket::Ignored),
        other => err(format!("loại gói Socket.IO lạ: {other:?}")),
    }
}

/// Khung CONNECT của namespace mặc định kèm dữ liệu xác thực: `40{...}`.
pub fn encode_connect(auth: &Value) -> String {
    format!("40{auth}")
}

pub const PONG: &str = "3";
pub const ENGINE_CLOSE: &str = "1";

/// `https://host[:port]` → `wss://host[:port]/realtime/socket.io/?EIO=4&transport=websocket` (`http` → `ws`).
pub fn websocket_url(base: &str) -> Option<String> {
    let base = base.trim_end_matches('/');
    let rest = if let Some(rest) = base.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = base.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return None;
    };
    Some(format!("{rest}/realtime/socket.io/?EIO=4&transport=websocket"))
}

/// Lỗi xác thực của kết nối: server từ chối token (khác với lỗi mạng tạm thời).
pub fn is_auth_rejection(message: &str, data: Option<&Value>) -> bool {
    let lowered = message.to_lowercase();
    let code = data.and_then(|d| d.get("code")).and_then(Value::as_str).unwrap_or("").to_lowercase();
    ["unauthorized", "invalid_token", "invalid token", "token", "forbidden"].iter().any(|marker| lowered.contains(marker) || code.contains(marker))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn doc_goi_open_cua_engine_io() {
        let packet = parse_engine(r#"0{"sid":"abc","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}"#).unwrap();
        assert_eq!(packet, EnginePacket::Open(OpenInfo { sid: "abc".into(), ping_interval_ms: 25_000, ping_timeout_ms: 20_000 }));
    }

    #[test]
    fn doc_ping_pong_va_message() {
        assert_eq!(parse_engine("2").unwrap(), EnginePacket::Ping(String::new()));
        assert_eq!(parse_engine("2probe").unwrap(), EnginePacket::Ping("probe".into()));
        assert_eq!(parse_engine("3").unwrap(), EnginePacket::Pong(String::new()));
        assert_eq!(parse_engine("1").unwrap(), EnginePacket::Close);
        assert_eq!(parse_engine("6").unwrap(), EnginePacket::Noop);
        assert_eq!(parse_engine(r#"42["a",1]"#).unwrap(), EnginePacket::Message(r#"2["a",1]"#.into()));
    }

    #[test]
    fn goi_engine_hong_thi_bao_loi_khong_panic() {
        for bad in ["", "9x", "0{khong-phai-json"] {
            assert!(parse_engine(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn doc_connect_va_loi_connect() {
        assert_eq!(parse_socket(r#"0{"sid":"s1"}"#).unwrap(), SocketPacket::Connect { sid: Some("s1".into()) });
        assert_eq!(parse_socket(r#"0/ns,{"sid":"s2"}"#).unwrap(), SocketPacket::Connect { sid: Some("s2".into()) });
        assert_eq!(parse_socket("0").unwrap(), SocketPacket::Connect { sid: None });
        match parse_socket(r#"4{"message":"unauthorized","data":{"code":"invalid_token"}}"#).unwrap() {
            SocketPacket::ConnectError { message, data } => {
                assert_eq!(message, "unauthorized");
                assert!(is_auth_rejection(&message, data.as_ref()));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(parse_socket("1").unwrap(), SocketPacket::Disconnect);
    }

    #[test]
    fn doc_su_kien_co_va_khong_co_ma_xac_nhan() {
        let packet = parse_socket(r#"2["assistant.notice",{"id":"n1"},7]"#).unwrap();
        assert_eq!(packet, SocketPacket::Event { name: "assistant.notice".into(), args: vec![json!({"id": "n1"}), json!(7)], ack_id: None });
        let packet = parse_socket(r#"2123["session.ready",{"userId":"u"}]"#).unwrap();
        assert_eq!(packet, SocketPacket::Event { name: "session.ready".into(), args: vec![json!({"userId": "u"})], ack_id: Some(123) });
        let packet = parse_socket(r#"2/ns,["x"]"#).unwrap();
        assert_eq!(packet, SocketPacket::Event { name: "x".into(), args: vec![], ack_id: None });
    }

    #[test]
    fn goi_socket_sai_thi_bao_loi_va_goi_nhi_phan_bi_bo_qua() {
        for bad in ["", "2", "2{}", "2[]", "2[5]", "2not-json", "9x"] {
            assert!(parse_socket(bad).is_err(), "{bad:?}");
        }
        assert_eq!(parse_socket("51-[\"x\",{\"_placeholder\":true,\"num\":0}]").unwrap(), SocketPacket::Ignored);
    }

    #[test]
    fn dung_khung_connect_kem_xac_thuc() {
        let frame = encode_connect(&json!({"deviceToken": "t", "kind": "assistant", "appVersion": "0.2.0"}));
        assert!(frame.starts_with("40{"));
        let value: Value = serde_json::from_str(&frame[2..]).unwrap();
        assert_eq!(value["kind"], "assistant");
    }

    #[test]
    fn dia_chi_websocket() {
        assert_eq!(websocket_url("https://erp.svndts.com/"), Some("wss://erp.svndts.com/realtime/socket.io/?EIO=4&transport=websocket".into()));
        assert_eq!(websocket_url("http://127.0.0.1:8090"), Some("ws://127.0.0.1:8090/realtime/socket.io/?EIO=4&transport=websocket".into()));
        assert_eq!(websocket_url("ftp://x"), None);
    }

    #[test]
    fn nhan_ra_loi_xac_thuc_khong_nhan_nham_loi_mang() {
        assert!(is_auth_rejection("Unauthorized", None));
        assert!(is_auth_rejection("", Some(&json!({"code": "INVALID_TOKEN"}))));
        assert!(!is_auth_rejection("xs overloaded", None));
        assert!(!is_auth_rejection("", None));
    }
}
