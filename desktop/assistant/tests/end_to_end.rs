//! Đầu-cuối trên Linux: máy chủ giả nói đúng hợp đồng (`docs/desktop-assistant.md`) ở localhost, bộ điều phối thật chạy với
//! các phần của Windows được thay bằng bản ghi lại.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use erp_assistant::chat::{BridgeMessage, ChatTab, ChatTarget};
use erp_assistant::engine::{Command, Core, CoreConfig, CoreDeps, MemoryTokenStore, Platform, ToastSpec, ToastTarget, TokenStore, UiSink};
use erp_assistant::update::UpdateTiming;
use erp_assistant::model::Category;
use erp_assistant::secret::Secret;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;

const TOKEN: &str = "tok-secret-1234567890";
const DEVICE_CODE: &str = "dev-code-ABCDEFGHIJKLMNOP";

#[derive(Default)]
struct Srv {
    link_requests: usize,
    polls: usize,
    approve_after_polls: usize,
    poll_bodies: Vec<Value>,
    missed: Vec<Value>,
    page_size: usize,
    notices_afters: Vec<Option<String>>,
    reject_token: bool,
    ws_connects: usize,
    ws_uris: Vec<String>,
    ws_auths: Vec<Value>,
    /// `POST …/notices/read`: thân của từng lần báo đã đọc.
    read_posts: Vec<Value>,
    /// `POST …/notices/state`: trả `read`/`removed` này (lọc theo mã máy hỏi); hỏi bao nhiêu lần.
    state_read: Vec<String>,
    state_removed: Vec<String>,
    state_calls: usize,
    /// Tiêu đề `Authorization` của từng lượt nâng cấp websocket (máy chủ thật kiểm nó TRƯỚC gói `connect`).
    ws_bearers: Vec<Option<String>>,
    /// Số lượt nâng cấp bị từ chối vì thiếu/sai khoá ở tiêu đề (giống allowRequest của realtime-api).
    ws_upgrade_rejects: usize,
    /// Trang cũ hơn: (before, category, limit) của từng lần gọi.
    older_calls: Vec<(Option<String>, Option<String>, String)>,
    older_delay_ms: u64,
    older_fail_next: usize,
    older_unauthorized: bool,
    /// Khoá cũ còn hiệu lực ngoài khoá do lần đổi mã cấp (để thử liên kết lại).
    extra_tokens: Vec<String>,
    /// Các lần `DELETE …/devices/self`: khoá Bearer đã gửi.
    revokes: Vec<String>,
    /// Trả về cho DELETE devices/self (mặc định 204).
    revoke_status: u16,
    revoke_delay_ms: u64,
    /// `POST …/web-session`: (Bearer, thân yêu cầu) của từng lần gọi.
    web_sessions: Vec<(String, Value)>,
    /// Trả về cho web-session (0 = 200).
    web_session_status: u16,
    /// Mã người dùng server trả khi đổi mã lấy khoá (mặc định `u-a`).
    token_user_id: Option<String>,
    /// `POST …/link-codes/describe`: Some = trả tài khoản của mã; None = 404 (server chưa có endpoint).
    describe: Option<Value>,
    describes: usize,
    describe_delay_ms: u64,
    /// `GET …/latest` (None = 503 chưa có bản).
    latest: Option<Value>,
    latest_hits: usize,
    /// Bộ cài phát ở `GET …/installer` (không mã).
    installer: Vec<u8>,
    installer_queries: Vec<String>,
}

struct Server {
    port: u16,
    state: Arc<Mutex<Srv>>,
    push: broadcast::Sender<String>,
    _runtime: tokio::runtime::Runtime,
}

impl Server {
    fn start(configure: impl FnOnce(&mut Srv)) -> Server {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        let mut srv = Srv { approve_after_polls: 1, page_size: 100, ..Srv::default() };
        configure(&mut srv);
        let state = Arc::new(Mutex::new(srv));
        let (push, _) = broadcast::channel(256);
        let listener = runtime.block_on(TcpListener::bind("127.0.0.1:0")).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (accept_state, accept_push) = (state.clone(), push.clone());
        runtime.spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { break };
                tokio::spawn(connection(stream, accept_state.clone(), accept_push.clone()));
            }
        });
        Server { port, state, push, _runtime: runtime }
    }

    fn base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn send_event(&self, name: &str, payload: Value) {
        let _ = self.push.send(format!("42{}", json!([name, payload])));
    }

    fn notice(&self, id: &str, category: &str, alert: bool) {
        self.send_event("assistant.notice", notice_json(id, category, alert));
    }

    fn drop_connections(&self) {
        let _ = self.push.send("CLOSE".into());
    }
}

/// Thông báo thứ `i` (giờ tăng dần theo `i`, nên `c<i>` càng lớn càng mới).
fn notice_seq(i: u64, category: &str) -> Value {
    let prefix = if category == "work_chat" { "w" } else { "c" };
    json!({
        "id": format!("{prefix}{i}"), "category": category, "title": format!("Tin {i}"), "body": "",
        "link": format!("/dashboard#x/{i}"), "occurredAt": erp_assistant::clock::iso_from_secs(1_790_000_000 + i), "alert": false
    })
}

fn notice_json(id: &str, category: &str, alert: bool) -> Value {
    json!({
        "id": id, "category": category, "title": format!("Tiêu đề {id}"), "body": "Nội dung",
        "link": format!("/dashboard#x/{id}"), "occurredAt": erp_assistant::clock::iso_from_secs(erp_assistant::clock::now_secs()), "alert": alert
    })
}

async fn connection(stream: TcpStream, state: Arc<Mutex<Srv>>, push: broadcast::Sender<String>) {
    let mut peek = [0u8; 2048];
    let mut is_ws = false;
    for _ in 0..200 {
        let Ok(n) = stream.peek(&mut peek).await else { return };
        let head = String::from_utf8_lossy(&peek[..n]).to_lowercase();
        if head.contains("\r\n\r\n") {
            is_ws = head.contains("upgrade: websocket");
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    if is_ws {
        websocket(stream, state, push).await;
    } else {
        http(stream, state).await;
    }
}

async fn websocket(stream: TcpStream, state: Arc<Mutex<Srv>>, push: broadcast::Sender<String>) {
    let mut uri = String::new();
    let mut bearer: Option<String> = None;
    let valid: Vec<String> = {
        let srv = state.lock().unwrap();
        std::iter::once(TOKEN.to_string()).chain(srv.extra_tokens.iter().cloned()).collect()
    };
    let reject_all = state.lock().unwrap().reject_token;
    let mut upgrade_rejected = false;
    let callback = |request: &tokio_tungstenite::tungstenite::handshake::server::Request, response| {
        uri = request.uri().to_string();
        bearer = request.headers().get("authorization").and_then(|v| v.to_str().ok()).map(str::to_owned);
        // Như allowRequest của realtime-api: không có Origin/cookie thì chỉ nhận khoá thiết bị còn hiệu lực trong Authorization.
        let ok = reject_all || bearer.as_deref().and_then(|v| v.strip_prefix("Bearer ")).is_some_and(|t| valid.iter().any(|x| x == t));
        if ok {
            Ok(response)
        } else {
            upgrade_rejected = true;
            let mut denied = tokio_tungstenite::tungstenite::handshake::server::ErrorResponse::new(Some("Bad request".to_string()));
            *denied.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::BAD_REQUEST;
            Err(denied)
        }
    };
    let accepted = tokio_tungstenite::accept_hdr_async(stream, callback).await;
    if upgrade_rejected {
        state.lock().unwrap().ws_upgrade_rejects += 1;
    }
    let Ok(mut ws) = accepted else { return };
    state.lock().unwrap().ws_bearers.push(bearer);
    let mut rx = push.subscribe();
    {
        let mut srv = state.lock().unwrap();
        srv.ws_connects += 1;
        srv.ws_uris.push(uri);
    }
    let _ = ws.send(Message::Text(r#"0{"sid":"eio-1","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}"#.into())).await;
    // Chờ CONNECT kèm xác thực.
    let auth = loop {
        match ws.next().await {
            Some(Ok(Message::Text(text))) if text.as_str().starts_with("40") => break serde_json::from_str::<Value>(&text.as_str()[2..]).unwrap_or(Value::Null),
            Some(Ok(_)) => continue,
            _ => return,
        }
    };
    let reject = {
        let mut srv = state.lock().unwrap();
        srv.ws_auths.push(auth.clone());
        srv.reject_token || (auth["deviceToken"] != TOKEN && !srv.extra_tokens.iter().any(|t| auth["deviceToken"] == t.as_str()))
    };
    if reject {
        let _ = ws.send(Message::Text(r#"44{"message":"unauthorized","data":{"code":"invalid_token"}}"#.into())).await;
        let _ = ws.close(None).await;
        return;
    }
    let _ = ws.send(Message::Text(r#"40{"sid":"sio-1"}"#.into())).await;
    let _ = ws.send(Message::Text(format!("42{}", json!(["session.ready", {"sessionId": "s", "tenantId": "t", "userId": "u"}])).into())).await;
    loop {
        tokio::select! {
            frame = rx.recv() => match frame {
                Ok(frame) if frame == "CLOSE" => { let _ = ws.close(None).await; return; }
                Ok(frame) => { if ws.send(Message::Text(frame.into())).await.is_err() { return; } }
                Err(_) => return,
            },
            incoming = ws.next() => match incoming {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                _ => {}
            },
        }
    }
}

async fn http(mut stream: TcpStream, state: Arc<Mutex<Srv>>) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let Ok(n) = stream.read(&mut chunk).await else { return };
        if n == 0 {
            return;
        }
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or("").to_string();
    let headers: HashMap<String, String> =
        lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string())).collect();
    let length: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    while buffer.len() < header_end + length {
        let Ok(n) = stream.read(&mut chunk).await else { return };
        if n == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..n]);
    }
    let body: Value = serde_json::from_slice(&buffer[header_end..]).unwrap_or(Value::Null);
    let mut parts = request_line.split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let (path, query) = target.split_once('?').unwrap_or((target, ""));

    let mut delay_ms = 0u64;
    let mut binary: Option<Vec<u8>> = None;
    let (status, response) = match (method, path) {
        ("POST", "/api/auth/v1/desktop/web-session") => {
            let mut srv = state.lock().unwrap();
            let bearer = headers.get("authorization").map(String::as_str).unwrap_or("").trim_start_matches("Bearer ").to_owned();
            srv.web_sessions.push((bearer.clone(), body.clone()));
            let n = srv.web_sessions.len();
            let known = bearer == TOKEN || srv.extra_tokens.contains(&bearer);
            if !known {
                (401, json!({"message": "unauthorized"}))
            } else if srv.web_session_status != 0 {
                (srv.web_session_status, json!({"message": "lỗi"}))
            } else {
                let next = body["next"].as_str().unwrap_or("/desktop/chat").to_owned();
                (200, json!({"url": format!("/api/auth/v1/desktop/web-session/redeem?code=ws-one-time-{n}"), "next": next}))
            }
        }
        ("POST", "/api/auth/v1/desktop/link-codes/describe") => {
            let mut srv = state.lock().unwrap();
            srv.describes += 1;
            delay_ms = srv.describe_delay_ms;
            match srv.describe.clone() {
                Some(owner) => (200, owner),
                None => (404, json!({"message": "không có"})),
            }
        }
        ("GET", "/api/auth/v1/desktop/latest") => {
            let mut srv = state.lock().unwrap();
            srv.latest_hits += 1;
            match srv.latest.clone() {
                Some(latest) => (200, latest),
                None => (503, json!({"message": "chưa có bản phát hành"})),
            }
        }
        ("GET", "/api/auth/v1/desktop/installer") => {
            let mut srv = state.lock().unwrap();
            srv.installer_queries.push(query.to_owned());
            binary = Some(srv.installer.clone());
            (200, Value::Null)
        }
        ("POST", "/api/auth/v1/desktop/link-requests") => {
            state.lock().unwrap().link_requests += 1;
            (201, json!({"deviceCode": DEVICE_CODE, "userCode": "WXYZ-2345", "verifyPath": "/account/desktop-assistant?code=WXYZ-2345", "expiresIn": 600, "interval": 1}))
        }
        ("POST", "/api/auth/v1/desktop/link-requests/token") => {
            let mut srv = state.lock().unwrap();
            srv.polls += 1;
            srv.poll_bodies.push(body.clone());
            let code_ok = body["deviceCode"].as_str().is_some_and(|c| c.len() >= 16);
            if !code_ok {
                (410, json!({"status": "expired"}))
            } else if srv.polls < srv.approve_after_polls {
                (200, json!({"status": "pending"}))
            } else {
                let user_id = srv.token_user_id.clone().unwrap_or_else(|| "u-a".into());
                (200, json!({"status": "approved", "deviceToken": TOKEN, "deviceId": "dev-1", "userName": "Nguyễn Văn A", "userId": user_id}))
            }
        }
        ("GET", "/api/realtime/v1/desktop/notices") => {
            let mut srv = state.lock().unwrap();
            let param = |name: &str| query.split('&').find_map(|p| p.strip_prefix(&format!("{name}="))).map(str::to_owned);
            let older = param("before").is_some() || param("category").is_some();
            let bearer = headers.get("authorization").map(String::as_str).unwrap_or("");
            let known = bearer == format!("Bearer {TOKEN}") || srv.extra_tokens.iter().any(|t| bearer == format!("Bearer {t}"));
            if !known || srv.reject_token || (older && srv.older_unauthorized) {
                (401, json!({"message": "unauthorized"}))
            } else if older {
                let (before, category) = (param("before"), param("category"));
                let limit: usize = param("limit").and_then(|v| v.parse().ok()).unwrap_or(30);
                srv.older_calls.push((before.clone(), category.clone(), limit.to_string()));
                delay_ms = srv.older_delay_ms;
                if srv.older_fail_next > 0 {
                    srv.older_fail_next -= 1;
                    (500, json!({"message": "lỗi"}))
                } else {
                    let of_category: Vec<Value> = srv.missed.iter().filter(|n| category.as_deref().is_none_or(|c| n["category"] == c)).cloned().collect();
                    // Mốc không còn trong hộp: trả rỗng, hasMore=false (hợp đồng).
                    let end = match &before {
                        Some(id) => of_category.iter().position(|n| n["id"] == id.as_str()).unwrap_or(0),
                        None => of_category.len(),
                    };
                    let start = end.saturating_sub(limit);
                    (200, json!({"items": of_category[start..end].to_vec(), "hasMore": start > 0}))
                }
            } else {
                let after = param("after");
                srv.notices_afters.push(after.clone());
                let start = after.and_then(|id| srv.missed.iter().position(|n| n["id"] == id.as_str()).map(|i| i + 1)).unwrap_or(0);
                let end = (start + srv.page_size).min(srv.missed.len());
                (200, json!({"items": srv.missed[start..end].to_vec(), "hasMore": end < srv.missed.len()}))
            }
        }
        ("POST", "/api/realtime/v1/desktop/notices/read") => {
            let mut srv = state.lock().unwrap();
            srv.read_posts.push(body.clone());
            (200, json!({"updated": 1}))
        }
        ("POST", "/api/realtime/v1/desktop/notices/state") => {
            let mut srv = state.lock().unwrap();
            srv.state_calls += 1;
            let asked: Vec<String> = body["ids"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default();
            let keep = |list: &[String]| list.iter().filter(|id| asked.contains(id)).cloned().collect::<Vec<_>>();
            (200, json!({"read": keep(&srv.state_read), "removed": keep(&srv.state_removed)}))
        }
        ("DELETE", "/api/auth/v1/desktop/devices/self") => {
            let mut srv = state.lock().unwrap();
            let bearer = headers.get("authorization").map(String::as_str).unwrap_or("").trim_start_matches("Bearer ").to_owned();
            srv.revokes.push(bearer);
            delay_ms = srv.revoke_delay_ms;
            let status = if srv.revoke_status == 0 { 204 } else { srv.revoke_status };
            (status, json!(null))
        }
        _ => (404, json!({"message": "không có"})),
    };
    if delay_ms > 0 {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
    if let Some(bytes) = binary {
        let head = format!("HTTP/1.1 {status} X\r\ncontent-type: application/octet-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", bytes.len());
        let _ = stream.write_all(head.as_bytes()).await;
        let _ = stream.write_all(&bytes).await;
        let _ = stream.shutdown().await;
        return;
    }
    let text = response.to_string();
    let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len());
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[derive(Default)]
struct Recorder {
    toasts: Mutex<Vec<ToastSpec>>,
    opened: Mutex<Vec<String>>,
    autostart: Mutex<Vec<bool>>,
    changes: AtomicUsize,
    chats: Mutex<Vec<ChatTarget>>,
    chat_loads: Mutex<Vec<String>>,
    chat_resets: AtomicUsize,
    /// Giây rảnh giả (mặc định 0: người dùng đang dùng máy).
    idle: AtomicU64,
    updates: Mutex<Vec<(std::path::PathBuf, Vec<u8>)>>,
    cases: Mutex<Vec<String>>,
    panel_requests: AtomicUsize,
    case_loads: Mutex<Vec<String>>,
    case_errors: Mutex<Vec<String>>,
    meetings: Mutex<Vec<String>>,
}

impl Platform for Recorder {
    fn toast(&self, spec: ToastSpec) {
        self.toasts.lock().unwrap().push(spec);
    }
    fn open_url(&self, url: &str) {
        self.opened.lock().unwrap().push(url.to_owned());
    }
    fn set_autostart(&self, enabled: bool) {
        self.autostart.lock().unwrap().push(enabled);
    }
    fn open_chat(&self, target: ChatTarget) {
        self.chats.lock().unwrap().push(target);
    }
    fn chat_load(&self, url: &str) {
        self.chat_loads.lock().unwrap().push(url.to_owned());
    }
    fn chat_reset(&self) {
        self.chat_resets.fetch_add(1, Ordering::SeqCst);
    }
    fn idle_secs(&self) -> u64 {
        self.idle.load(Ordering::SeqCst)
    }
    fn request_panel(&self) {
        self.panel_requests.fetch_add(1, Ordering::SeqCst);
    }
    fn open_case(&self, instance_id: &str) {
        self.cases.lock().unwrap().push(instance_id.to_owned());
    }
    fn open_meeting(&self, code: &str) {
        self.meetings.lock().unwrap().push(code.to_owned());
    }
    fn case_load(&self, url: &str) {
        self.case_loads.lock().unwrap().push(url.to_owned());
    }
    fn case_error(&self, next: &str) {
        self.case_errors.lock().unwrap().push(next.to_owned());
    }
    fn apply_update(&self, installer: &std::path::Path) {
        let bytes = std::fs::read(installer).unwrap_or_default();
        self.updates.lock().unwrap().push((installer.to_owned(), bytes));
    }
}

impl UiSink for Recorder {
    fn changed(&self) {
        self.changes.fetch_add(1, Ordering::SeqCst);
    }
}

fn config(server: &Server, dir: &std::path::Path) -> CoreConfig {
    let update = server.state.lock().unwrap().latest.as_ref().map(|_| UpdateTiming {
        enabled: true,
        first_delay: Duration::from_millis(50),
        interval: Duration::from_secs(3600),
        idle_poll: Duration::from_millis(50),
        idle_needed: Duration::from_secs(120),
    });
    CoreConfig {
        base_url: server.base(),
        dir: dir.to_owned(),
        device_name: "TEST-PC".into(),
        os: "windows 11 (23H2, build 22631.4460)".into(),
        update: update.unwrap_or_else(UpdateTiming::disabled),
    }
}

struct Harness {
    core: Option<Core>,
    rec: Arc<Recorder>,
    tokens: Arc<MemoryTokenStore>,
    dir: std::path::PathBuf,
}

impl Harness {
    fn new(server: &Server, name: &str) -> Harness {
        Harness::with_token(server, name, None)
    }

    /// Chuẩn bị kho trên máy (đúng như app đã lưu lần trước) rồi mới khởi động app.
    fn with_store(server: &Server, name: &str, range: std::ops::Range<u64>, cursor: &str) -> Harness {
        let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-{name}-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut store = erp_assistant::store::NoticeStore::new();
        for i in range {
            store.insert(serde_json::from_value(notice_seq(i, "chat")).unwrap(), 1);
        }
        store.set_cursor(cursor);
        store.save(&dir.join("notices.json")).unwrap();
        Harness::start(server, dir, Some(TOKEN))
    }

    fn with_token(server: &Server, name: &str, token: Option<&str>) -> Harness {
        let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-{name}-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
        std::fs::create_dir_all(&dir).unwrap();
        Harness::start(server, dir, token)
    }

    fn start(server: &Server, dir: std::path::PathBuf, token: Option<&str>) -> Harness {
        let rec = Arc::new(Recorder::default());
        let tokens = Arc::new(MemoryTokenStore::default());
        if let Some(token) = token {
            tokens.save(token).unwrap();
        }
        let core = Core::start(
            config(server, &dir),
            CoreDeps { tokens: tokens.clone(), platform: rec.clone(), ui: rec.clone() },
        );
        Harness { core: Some(core), rec, tokens, dir }
    }

    fn core(&self) -> &Core {
        self.core.as_ref().unwrap()
    }

    fn toasts(&self) -> Vec<ToastSpec> {
        self.rec.toasts.lock().unwrap().clone()
    }

    fn restart(&mut self, server: &Server) {
        self.core.take().unwrap().shutdown();
        let core = Core::start(
            config(server, &self.dir),
            CoreDeps { tokens: self.tokens.clone(), platform: self.rec.clone(), ui: self.rec.clone() },
        );
        self.core = Some(core);
    }
}

fn wait_until(what: &str, timeout_secs: u64, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        if condition() {
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    panic!("hết thời gian chờ: {what}");
}

fn link_and_connect(harness: &Harness) {
    harness.core().send(Command::Link);
    wait_until("đã liên kết", 10, || harness.core().is_linked());
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
}

#[test]
fn lien_ket_xong_thi_bao_san_sang_roi_nhan_thong_bao_dung_luat() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "link");

    harness.core().send(Command::Link);
    wait_until("mở trang xác nhận", 5, || !harness.rec.opened.lock().unwrap().is_empty());
    assert_eq!(harness.rec.opened.lock().unwrap()[0], format!("{}/account/desktop-assistant?code=WXYZ-2345", server.base()), "ghép verifyPath với địa chỉ ERP");
    assert!(harness.toasts().iter().any(|t| t.body.contains("WXYZ-2345")), "hiện mã để đối chiếu");

    wait_until("liên kết xong", 10, || harness.core().is_linked());
    assert_eq!(harness.tokens.load().as_deref(), Some(TOKEN), "khoá vào kho khoá, không vào tệp thường");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    assert_eq!(harness.toasts().iter().filter(|t| t.title == "Trợ lý SVN ERP đã sẵn sàng").count(), 1, "đúng MỘT thông báo sẵn sàng");
    assert_eq!(server.state.lock().unwrap().poll_bodies[0]["deviceName"], "TEST-PC");
    assert_eq!(server.state.lock().unwrap().poll_bodies[0]["os"], "windows 11 (23H2, build 22631.4460)");
    assert_eq!(harness.core().snapshot().account_name.as_deref(), Some("Nguyễn Văn A"));

    // Xác thực kèm đúng khoá, loại "assistant", địa chỉ websocket đúng.
    wait_until("server thấy kết nối", 5, || server.state.lock().unwrap().ws_connects >= 1);
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.ws_auths[0]["deviceToken"], TOKEN);
        assert_eq!(srv.ws_auths[0]["kind"], "assistant");
        assert_eq!(srv.ws_uris[0], "/realtime/socket.io/?EIO=4&transport=websocket");
        // Khoá thiết bị còn nằm ở tiêu đề của lượt nâng cấp (máy chủ thật đòi nó trước gói connect), và không bị từ chối.
        assert_eq!(srv.ws_bearers[0].as_deref(), Some(format!("Bearer {TOKEN}").as_str()));
        assert_eq!(srv.ws_upgrade_rejects, 0);
    }

    let before = harness.toasts().len();
    server.notice("n-1", "notification", true);
    wait_until("nhận n-1", 5, || harness.core().unread_total() == 1);
    wait_until("toast n-1", 5, || harness.toasts().len() == before + 1);
    let toast = harness.toasts().last().unwrap().clone();
    assert_eq!(toast.title, "Tiêu đề n-1");
    assert_eq!(toast.target, ToastTarget::Link("/dashboard#x/n-1".into()));

    // Gửi lại cùng id: khử trùng, không báo lại, không thêm mục.
    server.notice("n-1", "notification", true);
    // alert=false (người dùng đang mở web): vào danh sách nhưng im.
    server.notice("n-2", "chat", false);
    wait_until("nhận n-2", 5, || harness.core().unread_total() == 2);
    // Tắt báo chat nội bộ: vào danh sách nhưng im, mục khác vẫn báo.
    harness.core().send(Command::SetAlert(Category::Chat, false));
    wait_until("đã tắt báo chat", 5, || !harness.core().snapshot().categories[1].alert);
    server.notice("n-3", "chat", true);
    server.notice("n-4", "work_chat", true);
    wait_until("nhận n-4", 5, || harness.core().unread_total() == 4);
    wait_until("toast n-4", 5, || harness.toasts().iter().any(|t| t.title == "Tiêu đề n-4"));
    let toasts = harness.toasts();
    assert_eq!(toasts.len(), before + 2, "chỉ n-1 và n-4 được báo: {toasts:?}");
    assert!(!toasts.iter().any(|t| t.title == "Tiêu đề n-2" || t.title == "Tiêu đề n-3"));

    let snapshot = harness.core().snapshot();
    assert_eq!(snapshot.categories[0].unread, 1);
    assert_eq!(snapshot.categories[1].unread, 2);
    assert_eq!(snapshot.categories[2].unread, 1);
    assert_eq!(snapshot.categories[1].items.len(), 2);
}

#[test]
fn ma_duyet_san_tu_web_lien_ket_ngay_khong_xin_ma_va_thay_the_lien_ket_cu() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "code", Some("khoa-cu-khong-hop-le-12345"));
    wait_until("bị gỡ vì khoá cũ sai", 10, || !harness.core().is_linked());

    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("liên kết bằng mã", 10, || harness.core().is_linked());
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    let srv = server.state.lock().unwrap();
    assert_eq!(srv.link_requests, 0, "không xin mã mới khi đã có mã duyệt sẵn");
    assert_eq!(srv.poll_bodies[0]["deviceCode"], DEVICE_CODE);
    assert_eq!(srv.poll_bodies[0]["deviceName"], "TEST-PC");
    drop(srv);
    assert_eq!(harness.tokens.load().as_deref(), Some(TOKEN));
}

#[test]
fn bu_thong_bao_bo_lo_chi_bao_mot_lan_va_khong_bao_lai_khi_noi_lai() {
    let missed: Vec<Value> = (0..5).map(|i| notice_json(&format!("m{i}"), if i % 2 == 0 { "chat" } else { "notification" }, true)).collect();
    let server = Server::start(|srv| {
        srv.missed = missed;
        srv.page_size = 2;
    });
    // Máy đã từng đồng bộ (có con trỏ): đây là bù bình thường, không phải lần đồng bộ đầu.
    let mut harness = Harness::with_store(&server, "missed", 0..1, "c0");
    harness.core().send(Command::MarkAll(Category::Chat));
    wait_until("bù đủ 5 mục", 10, || harness.core().unread_total() == 5);
    wait_until("thông báo tóm tắt", 10, || harness.toasts().iter().any(|t| t.body == "Bạn có 5 thông báo mới"));
    let toasts = harness.toasts();
    assert_eq!(toasts.len(), 1, "đúng một thông báo tóm tắt, không báo từng mục: {toasts:?}");
    assert_eq!(toasts[0].target, ToastTarget::List);
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.notices_afters, vec![Some("c0".into()), Some("m1".into()), Some("m3".into())], "phân trang theo id cuối trang");
    }

    // Nối lại: hỏi tiếp từ id cuối (m4), không có mục mới, không báo thêm.
    server.drop_connections();
    wait_until("nối lại", 15, || server.state.lock().unwrap().ws_connects >= 2);
    wait_until("hỏi bù lần hai", 10, || server.state.lock().unwrap().notices_afters.len() >= 4);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(server.state.lock().unwrap().notices_afters[3], Some("m4".into()));
    assert_eq!(harness.toasts().len(), 1);
    assert_eq!(harness.core().unread_total(), 5);
    let _ = &mut harness;
}

#[test]
fn danh_sach_con_nguyen_sau_khi_tat_va_mo_lai_app() {
    let server = Server::start(|_| {});
    let mut harness = Harness::with_token(&server, "restart", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    server.notice("n-1", "chat", true);
    server.notice("n-2", "work_chat", true);
    wait_until("nhận", 5, || harness.core().unread_total() == 2);
    let id = harness.core().snapshot().categories[1].items[0].id.clone();
    harness.core().send(Command::MarkRead(id));
    wait_until("đã đọc", 5, || harness.core().unread_total() == 1);
    harness.core().send(Command::SetAlert(Category::WorkChat, false));
    wait_until("đã tắt", 5, || !harness.core().snapshot().categories[2].alert);

    harness.restart(&server);
    let snapshot = harness.core().snapshot();
    assert!(snapshot.linked, "khoá còn trong kho khoá nên vẫn liên kết");
    assert_eq!(snapshot.unread_total, 1, "trạng thái đã đọc được giữ");
    assert_eq!(snapshot.categories[1].items.len(), 1);
    assert!(!snapshot.categories[2].alert, "cài đặt được giữ");
}

#[test]
fn may_bi_go_thi_xoa_khoa_va_danh_sach_va_bao_mot_lan() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "revoked");
    link_and_connect(&harness);
    server.notice("n-1", "chat", false);
    wait_until("có thông báo", 5, || harness.core().unread_total() == 1);

    server.send_event("assistant.revoked", json!({"reason": "người dùng gỡ máy trên web"}));
    wait_until("bị gỡ", 10, || !harness.core().is_linked());
    assert_eq!(harness.tokens.load(), None, "xoá khoá");
    assert_eq!(harness.core().unread_total(), 0, "xoá danh sách của tài khoản cũ");
    assert!(harness.toasts().iter().any(|t| t.title == "SVN ERP · Đã gỡ liên kết"));
    let ws_connects = server.state.lock().unwrap().ws_connects;
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(server.state.lock().unwrap().ws_connects, ws_connects, "không nối lại sau khi bị gỡ");
}

#[test]
fn server_tu_choi_khoa_thi_coi_nhu_bi_go_khong_thu_lai() {
    let server = Server::start(|srv| srv.reject_token = true);
    let harness = Harness::with_token(&server, "rejected", Some(TOKEN));
    wait_until("bị gỡ", 10, || !harness.core().is_linked());
    assert_eq!(harness.tokens.load(), None);
    let connects = server.state.lock().unwrap().ws_connects;
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(server.state.lock().unwrap().ws_connects, connects, "không thử lại khi khoá bị từ chối");
}

#[test]
fn mat_mang_thi_giu_nguyen_lien_ket_va_noi_lai() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "reconnect", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    server.drop_connections();
    wait_until("nối lại", 15, || server.state.lock().unwrap().ws_connects >= 2 && harness.core().snapshot().connected);
    assert!(harness.core().is_linked());
    assert_eq!(harness.tokens.load().as_deref(), Some(TOKEN));
}

#[test]
fn nhieu_thong_bao_cung_luc_chi_toi_da_3_toast_roi_gop_mot_ban_tom_tat() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "burst", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    for i in 0..20 {
        server.notice(&format!("b{i}"), "notification", true);
    }
    wait_until("nhận đủ 20", 10, || harness.core().unread_total() == 20);
    assert_eq!(harness.toasts().len(), 3, "tối đa 3 toast trong 10 giây");
    wait_until("bản tóm tắt", 15, || harness.toasts().iter().any(|t| t.body == "Có 17 thông báo mới"));
    assert_eq!(harness.toasts().len(), 4);
}

#[test]
fn tam_dung_thi_khong_bao_nhung_van_ghi_vao_danh_sach() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "pause", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    harness.core().send(Command::PauseSecs(3600));
    wait_until("đã tạm dừng", 5, || harness.core().snapshot().paused);
    server.notice("p-1", "notification", true);
    wait_until("vào danh sách", 5, || harness.core().unread_total() == 1);
    assert!(harness.toasts().is_empty());
    harness.core().send(Command::Resume);
    wait_until("hết tạm dừng", 5, || !harness.core().snapshot().paused);
    server.notice("p-2", "notification", true);
    wait_until("toast p-2", 5, || harness.toasts().len() == 1);
}

#[test]
fn mo_thong_bao_mo_dung_duong_dan_va_danh_dau_da_doc() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "open", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    server.notice("o-1", "chat", false);
    wait_until("có thông báo", 5, || harness.core().unread_total() == 1);
    harness.core().send(Command::OpenNotice("o-1".into()));
    wait_until("đã mở", 5, || !harness.rec.opened.lock().unwrap().is_empty());
    assert_eq!(harness.rec.opened.lock().unwrap()[0], format!("{}/dashboard#x/o-1", server.base()));
    wait_until("đã đọc", 5, || harness.core().unread_total() == 0);
    harness.core().send(Command::OpenNotice("khong-co".into()));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(harness.rec.opened.lock().unwrap().len(), 1, "id không có thì không mở gì");
}

#[test]
fn tep_du_lieu_khong_chua_khoa_thiet_bi() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "secret");
    link_and_connect(&harness);
    server.notice("s-1", "chat", true);
    wait_until("có thông báo", 5, || harness.core().unread_total() == 1);
    for entry in std::fs::read_dir(&harness.dir).unwrap() {
        let path = entry.unwrap().path();
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(!text.contains(TOKEN), "{path:?} chứa khoá thiết bị");
        assert!(!text.contains(DEVICE_CODE), "{path:?} chứa mã thiết bị");
    }
}

// ---------------------------------------------------------------- tải dần khi cuộn

fn chat(harness: &Harness) -> erp_assistant::engine::CategoryView {
    harness.core().snapshot().categories.into_iter().find(|c| c.id == "chat").unwrap()
}

/// Server có 350 tin chat (c0..c349); máy đã lưu 200 tin mới nhất (c150..c349) và con trỏ ở c349.
fn big_inbox(srv: &mut Srv) {
    srv.missed = (0..350).map(|i| notice_seq(i, "chat")).collect();
}

fn more_chat(harness: &Harness, times: usize) {
    for _ in 0..times {
        harness.core().send(Command::More(Category::Chat));
    }
}

#[test]
fn cua_so_30_muc_nhan_them_khi_cuon_va_chua_doc_tinh_tren_toan_kho() {
    let server = Server::start(big_inbox);
    let harness = Harness::with_store(&server, "window", 150..350, "c349");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);

    let view = chat(&harness);
    assert_eq!(view.items.len(), 30, "mặc định 30 mục mới nhất");
    assert_eq!((view.items[0].id.as_str(), view.items[29].id.as_str()), ("c349", "c320"), "mới → cũ");
    assert!(view.has_more && !view.loading_more);
    assert_eq!(view.unread, 200, "chưa đọc tính trên TOÀN BỘ kho, không theo cửa sổ");
    let snapshot = harness.core().snapshot();
    assert_eq!(snapshot.unread_total, 200);
    assert!(snapshot.categories[0].items.is_empty() && !snapshot.categories[0].has_more, "mục khác không có gì");

    more_chat(&harness, 2);
    wait_until("nới 90", 5, || chat(&harness).items.len() == 90);
    assert!(server.state.lock().unwrap().older_calls.is_empty(), "còn mục trên máy thì không hỏi server");
    assert_eq!(chat(&harness).unread, 200);
}

#[test]
fn het_kho_may_thi_goi_before_hop_vao_kho_va_tran_200_khong_ghi_dia() {
    let server = Server::start(big_inbox);
    let harness = Harness::with_store(&server, "older", 150..350, "c349");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);

    more_chat(&harness, 5);
    wait_until("nới 180", 5, || chat(&harness).items.len() == 180);
    assert!(server.state.lock().unwrap().older_calls.is_empty());

    more_chat(&harness, 1); // 210 > 200 mục trên máy → lấy trang cũ hơn
    wait_until("đã lấy trang cũ hơn", 10, || chat(&harness).items.len() == 210);
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.older_calls, vec![(Some("c150".into()), Some("chat".into()), "30".into())], "before = mục cũ nhất trên máy");
    }
    let view = chat(&harness);
    assert!(!view.loading_more);
    assert!(view.has_more, "server báo còn mục cũ hơn (c0..c119)");
    assert_eq!(view.items[209].id, "c140", "cửa sổ 210 đã phủ 10 mục vừa tải (c149..c140); c139..c120 đã vào kho, chờ lần cuộn sau");
    assert_eq!(view.unread, 230, "chưa đọc gồm cả mục vừa tải");

    // Trần 200: phần vượt chỉ nằm trong bộ nhớ, tệp trên đĩa vẫn 200.
    let saved = erp_assistant::store::NoticeStore::load(&harness.dir.join("notices.json"));
    assert_eq!(saved.count(Category::Chat), 200, "không ghi phần vượt trần xuống đĩa");
    assert!(saved.contains("c349") && saved.contains("c150") && !saved.contains("c149"));

    // Cuộn tiếp: lấy trang cũ hơn nữa, mốc `before` dời sang mục cũ nhất mới.
    more_chat(&harness, 1);
    wait_until("trang thứ hai", 10, || server.state.lock().unwrap().older_calls.len() == 2);
    assert_eq!(server.state.lock().unwrap().older_calls[1].0.as_deref(), Some("c120"));
    wait_until("đủ 240 mục", 10, || chat(&harness).items.len() == 240);
}

#[test]
fn server_het_muc_cu_thi_has_more_false_va_khong_hoi_nua() {
    let server = Server::start(|srv| srv.missed = (0..200).map(|i| notice_seq(i, "chat")).collect());
    let harness = Harness::with_store(&server, "end", 0..200, "c199");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    assert!(chat(&harness).has_more, "đạt trần 200 mà chưa hỏi server thì có thể còn");

    more_chat(&harness, 6);
    wait_until("server trả rỗng", 10, || !server.state.lock().unwrap().older_calls.is_empty());
    wait_until("hết mục", 10, || !chat(&harness).has_more && !chat(&harness).loading_more);
    assert_eq!(server.state.lock().unwrap().older_calls[0].0.as_deref(), Some("c0"));
    assert_eq!(chat(&harness).items.len(), 200, "cửa sổ phủ hết kho");

    more_chat(&harness, 3);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(server.state.lock().unwrap().older_calls.len(), 1, "server đã báo hết thì không hỏi lại");
    assert!(!chat(&harness).has_more);
}

#[test]
fn kho_may_chua_toi_tran_va_chua_hoi_server_thi_has_more_false() {
    let server = Server::start(|srv| srv.missed = (0..40).map(|i| notice_seq(i, "chat")).collect());
    let harness = Harness::with_store(&server, "small", 0..40, "c39");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    assert!(chat(&harness).has_more, "cửa sổ 30 < 40 mục: còn mục chưa hiện");
    more_chat(&harness, 1);
    wait_until("hiện hết", 5, || chat(&harness).items.len() == 40);
    assert!(!chat(&harness).has_more, "kho 40 < 200 và chưa hỏi server: coi như hết");
    std::thread::sleep(Duration::from_millis(200));
    assert!(server.state.lock().unwrap().older_calls.is_empty());
}

#[test]
fn dang_tai_thi_khong_goi_trung() {
    let server = Server::start(|srv| {
        big_inbox(srv);
        srv.older_delay_ms = 600;
    });
    let harness = Harness::with_store(&server, "dedupe", 150..350, "c349");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    more_chat(&harness, 6);
    wait_until("đang tải", 5, || chat(&harness).loading_more);
    more_chat(&harness, 5); // cuộn tiếp trong lúc đang tải
    wait_until("tải xong", 10, || !chat(&harness).loading_more && chat(&harness).items.len() > 200);
    assert_eq!(server.state.lock().unwrap().older_calls.len(), 1, "chỉ MỘT lần gọi dù cuộn nhiều lần khi đang tải");
}

#[test]
fn server_tu_choi_khoa_khi_lay_trang_cu_thi_nhu_bi_go() {
    let server = Server::start(|srv| {
        big_inbox(srv);
        srv.older_unauthorized = true;
    });
    let harness = Harness::with_store(&server, "old401", 150..350, "c349");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    more_chat(&harness, 6);
    wait_until("bị gỡ", 10, || !harness.core().is_linked());
    assert_eq!(harness.tokens.load(), None, "xoá khoá");
    assert_eq!(harness.core().unread_total(), 0, "xoá danh sách");
    wait_until("báo đã gỡ liên kết", 3, || harness.toasts().iter().any(|t| t.title == "SVN ERP · Đã gỡ liên kết"));
}

#[test]
fn loi_mang_khi_lay_trang_cu_thi_khong_doi_du_lieu_va_thu_lai_duoc() {
    let server = Server::start(|srv| {
        big_inbox(srv);
        srv.older_fail_next = 1;
    });
    let harness = Harness::with_store(&server, "oldfail", 150..350, "c349");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    more_chat(&harness, 6);
    wait_until("lần đầu lỗi", 10, || server.state.lock().unwrap().older_calls.len() == 1);
    wait_until("không còn treo", 10, || !chat(&harness).loading_more);
    let view = chat(&harness);
    assert_eq!(view.items.len(), 200, "không đổi dữ liệu: vẫn chỉ 200 mục trên máy");
    assert!(view.has_more, "vẫn cho thử lại");
    assert!(harness.core().is_linked(), "lỗi mạng không làm mất liên kết");

    more_chat(&harness, 1); // lần cuộn sau thử lại
    wait_until("lần hai thành công", 10, || chat(&harness).items.len() > 200);
    assert_eq!(server.state.lock().unwrap().older_calls.len(), 2);
}

#[test]
fn muc_moi_chen_vao_dau_cua_so_tang_1_va_dong_cua_so_ve_30() {
    let server = Server::start(big_inbox);
    let harness = Harness::with_store(&server, "live", 150..350, "c349");
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    assert_eq!(chat(&harness).items.last().unwrap().id, "c320");

    server.send_event("assistant.notice", notice_seq(500, "chat"));
    wait_until("mục mới vào đầu", 5, || chat(&harness).items.first().is_some_and(|i| i.id == "c500"));
    let view = chat(&harness);
    assert_eq!(view.items.len(), 31, "cửa sổ tăng 1");
    assert_eq!(view.items.last().unwrap().id, "c320", "mục đang xem ở cuối không bị đẩy ra ngoài");
    assert_eq!(view.unread, 201);

    // Đánh dấu đã đọc một mục trong cửa sổ: chỉ đổi mục đó.
    harness.core().send(Command::MarkRead("c500".into()));
    wait_until("đã đọc", 5, || chat(&harness).unread == 200);
    assert!(chat(&harness).items[0].read);

    // Đóng cửa sổ: lần mở sau về 30.
    more_chat(&harness, 2);
    wait_until("nới", 5, || chat(&harness).items.len() == 91);
    harness.core().send(Command::ResetWindows);
    wait_until("về 30", 5, || chat(&harness).items.len() == 30);
}

// ---------------------------------------------------------------- cài tự động bằng mã trong tên tệp

fn log_path() -> std::path::PathBuf {
    static PATH: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        let path = std::env::temp_dir().join(format!("erp-assistant-e2e-log-{}.log", std::process::id()));
        erp_assistant::log::init(path.clone());
        path
    })
    .clone()
}

#[test]
fn da_lien_ket_ma_moi_thay_khoa_cu_khong_tao_trung_va_im_lang_khi_quiet() {
    let log = log_path();
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| srv.extra_tokens.push(old.clone()));
    let harness = Harness::with_token(&server, "relink", Some(&old));
    wait_until("nối bằng khoá cũ", 10, || harness.core().snapshot().connected);
    assert_eq!(server.state.lock().unwrap().ws_auths[0]["deviceToken"], old.as_str());
    server.notice("o-1", "chat", false);
    wait_until("có thông báo của tài khoản cũ", 5, || harness.core().unread_total() == 1);

    // Chạy lại tệp mới tải kèm mã (tài khoản trong mã có thể khác): thay khoá, bỏ danh sách của tài khoản cũ, không hỏi gì thêm.
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: true });
    wait_until("đã thay khoá", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    wait_until("nối lại bằng khoá mới", 10, || {
        let srv = server.state.lock().unwrap();
        srv.ws_auths.last().is_some_and(|a| a["deviceToken"] == TOKEN) && harness.core().snapshot().connected
    });
    assert_eq!(harness.core().unread_total(), 0, "danh sách của tài khoản cũ đã bị xoá");
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.link_requests, 0, "không xin mã mới");
        assert_eq!(srv.poll_bodies.len(), 1, "đúng một lần đổi mã");
    }
    assert!(harness.toasts().iter().all(|t| t.title != "Trợ lý SVN ERP đã sẵn sàng"), "chế độ im lặng: không toast");

    // Mã và khoá không nằm trong nhật ký, tệp dữ liệu.
    let text = std::fs::read_to_string(&log).unwrap_or_default();
    assert!(text.contains("đã liên kết"), "có ghi nhật ký: {text:?}");
    for secret in [DEVICE_CODE, TOKEN, old.as_str()] {
        assert!(!text.contains(secret), "nhật ký chứa bí mật");
    }
    for entry in std::fs::read_dir(&harness.dir).unwrap() {
        let file = std::fs::read_to_string(entry.unwrap().path()).unwrap_or_default();
        assert!(!file.contains(DEVICE_CODE) && !file.contains(TOKEN), "tệp dữ liệu chứa bí mật");
    }
}

#[test]
fn go_lien_ket_goi_server_go_may_bang_khoa_cu_roi_xoa_cuc_bo() {
    let log = log_path();
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "unlink");
    link_and_connect(&harness);
    server.notice("u-1", "chat", false);
    wait_until("có thông báo", 5, || harness.core().unread_total() == 1);

    harness.core().send(Command::Unlink);
    wait_until("đã xoá cục bộ", 5, || !harness.core().is_linked() && harness.tokens.load().is_none());
    wait_until("server nhận DELETE devices/self", 5, || !server.state.lock().unwrap().revokes.is_empty());
    assert_eq!(server.state.lock().unwrap().revokes, vec![TOKEN.to_owned()], "gửi đúng khoá cũ, đúng một lần");
    assert_eq!(harness.core().unread_total(), 0);
    let text = std::fs::read_to_string(&log).unwrap_or_default();
    assert!(!text.contains(TOKEN), "nhật ký chứa khoá");
}

#[test]
fn go_lien_ket_khi_server_loi_401_hoac_cham_van_xoa_cuc_bo_ngay() {
    for (name, status, delay) in [("u401", 401u16, 0u64), ("u500", 500, 0), ("uslow", 204, 8000)] {
        let server = Server::start(|srv| {
            srv.revoke_status = status;
            srv.revoke_delay_ms = delay;
        });
        let harness = Harness::new(&server, name);
        link_and_connect(&harness);
        let started = Instant::now();
        harness.core().send(Command::Unlink);
        wait_until("đã xoá cục bộ", 3, || !harness.core().is_linked() && harness.tokens.load().is_none());
        assert!(started.elapsed() < Duration::from_secs(3), "{name}: xoá cục bộ không chờ server");
        // Giao diện vẫn dùng được ngay (không bị kẹt chờ server).
        harness.core().send(Command::Link);
        wait_until("mở được luồng liên kết mới", 5, || harness.core().is_linked());
    }
}

#[test]
fn server_khong_chay_thi_go_lien_ket_van_xoa_cuc_bo() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "udown");
    link_and_connect(&harness);
    let base = server.base();
    drop(server);
    let _ = base;
    harness.core().send(Command::Unlink);
    wait_until("đã xoá cục bộ", 5, || !harness.core().is_linked() && harness.tokens.load().is_none());
}

#[test]
fn lien_ket_lai_sang_tai_khoan_khac_goi_devices_self_bang_khoa_cu() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| srv.extra_tokens.push(old.clone()));
    let harness = Harness::with_token(&server, "relink-revoke", Some(&old));
    wait_until("nối bằng khoá cũ", 10, || harness.core().snapshot().connected);
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: true });
    wait_until("đã thay khoá", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    wait_until("server nhận DELETE bằng khoá cũ", 5, || !server.state.lock().unwrap().revokes.is_empty());
    assert_eq!(server.state.lock().unwrap().revokes, vec![old.clone()], "gỡ bằng khoá cũ, không gỡ khoá mới");
}

#[test]
fn lien_ket_lan_dau_khong_goi_devices_self() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "first-no-revoke");
    link_and_connect(&harness);
    std::thread::sleep(Duration::from_millis(300));
    assert!(server.state.lock().unwrap().revokes.is_empty());
}

#[test]
fn ma_trong_ten_tep_khong_im_lang_thi_van_bao_san_sang_dung_mot_lan() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "namecode");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("đã liên kết", 10, || harness.core().is_linked());
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    assert_eq!(server.state.lock().unwrap().link_requests, 0, "không xin mã");
    assert_eq!(harness.toasts().iter().filter(|t| t.title == "Trợ lý SVN ERP đã sẵn sàng").count(), 1);
    assert!(harness.rec.opened.lock().unwrap().is_empty(), "không mở trình duyệt, không cần xác nhận thêm");
}

#[test]
fn ma_het_han_hoac_da_dung_thi_bao_loi_va_khong_giu_khoa() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "expired");
    // Server giả coi mã ngắn hơn 16 ký tự là hết hạn (410).
    harness.core().send(Command::LinkWithCode { code: Secret::new("het-han"), quiet: true });
    wait_until("báo lỗi", 10, || matches!(harness.core().snapshot().link, erp_assistant::engine::LinkView::Failed { .. }));
    assert!(!harness.core().is_linked());
    assert_eq!(harness.tokens.load(), None);
}

// ---------------------------------------------------------------- chat trong trợ lý (mục 5) và tự cập nhật (5e)

fn chat_notice(server: &Server, id: &str, category: &str, link: &str) {
    server.send_event(
        "assistant.notice",
        json!({"id": id, "category": category, "title": format!("Tin {id}"), "body": "Xin chào", "link": link, "occurredAt": "2026-12-03T10:42:00.000Z", "alert": true}),
    );
}

fn internal(id: &str) -> ChatTarget {
    ChatTarget { tab: ChatTab::Internal, conversation: Some(id.into()), work: None }
}

#[test]
fn khung_chat_xin_phien_web_bang_khoa_roi_mo_dia_chi_doi_ma() {
    let log = log_path();
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "chat-session", Some(TOKEN));
    harness.core().send(Command::ChatSession { next: "/desktop/chat?embed=1&tab=work&work=w-1".into() });
    wait_until("WebView chat được giao địa chỉ đổi mã", 5, || harness.rec.chat_loads.lock().unwrap().len() == 1);
    assert_eq!(harness.rec.chat_loads.lock().unwrap()[0], format!("{}/api/auth/v1/desktop/web-session/redeem?code=ws-one-time-1", server.base()));
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.web_sessions[0].0, TOKEN, "Bearer khoá thiết bị");
        assert_eq!(srv.web_sessions[0].1, json!({"next": "/desktop/chat?embed=1&tab=work&work=w-1"}));
    }
    // `next` lạ (không phải trang của trợ lý) → về trang chat mặc định.
    harness.core().send(Command::Bridge(BridgeMessage::Unread { internal: 0, work: 0 }));
    harness.core().send(Command::ChatSession { next: "/modules/finance".into() });
    wait_until("lần xin thứ hai", 5, || server.state.lock().unwrap().web_sessions.len() == 2);
    assert_eq!(server.state.lock().unwrap().web_sessions[1].1["next"], "/desktop/chat?embed=1&tab=internal");
    let text = std::fs::read_to_string(&log).unwrap_or_default();
    assert!(!text.contains("ws-one-time"), "mã đổi phiên không vào nhật ký");
}

#[test]
fn xin_phien_web_bi_401_thi_xu_ly_nhu_may_bi_go() {
    let server = Server::start(|srv| srv.web_session_status = 401);
    let harness = Harness::with_token(&server, "chat-401", Some(TOKEN));
    wait_until("đã nối", 10, || harness.core().snapshot().connected);
    harness.core().send(Command::ChatSession { next: "/desktop/chat".into() });
    wait_until("bị gỡ", 5, || !harness.core().is_linked());
    assert!(harness.tokens.load().is_none());
    assert!(harness.rec.chat_resets.load(Ordering::SeqCst) >= 1, "xoá phiên web của khung chat");
    assert!(harness.rec.chat_loads.lock().unwrap().is_empty());
}

#[test]
fn phien_het_han_lien_tiep_thi_xin_lai_cham_dan_va_het_khi_trang_chay_duoc() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "chat-expired", Some(TOKEN));
    harness.core().send(Command::Bridge(BridgeMessage::SessionExpired));
    wait_until("lần xin đầu: ngay", 3, || harness.rec.chat_loads.lock().unwrap().len() == 1);
    // Trang vẫn báo hết hạn (mã hỏng): lần sau phải chờ, không xin dồn dập.
    harness.core().send(Command::Bridge(BridgeMessage::SessionExpired));
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(server.state.lock().unwrap().web_sessions.len(), 1, "chưa tới 3 giây thì chưa xin lại");
    wait_until("lần xin thứ hai sau ~3 giây", 6, || harness.rec.chat_loads.lock().unwrap().len() == 2);
    // Trang chat chạy được (báo số chưa đọc): hết đếm, lần hết hạn sau xin lại ngay.
    harness.core().send(Command::Bridge(BridgeMessage::Unread { internal: 1, work: 0 }));
    harness.core().send(Command::Bridge(BridgeMessage::SessionExpired));
    wait_until("xin lại ngay", 2, || harness.rec.chat_loads.lock().unwrap().len() == 3);
}

#[test]
fn so_chua_doc_chat_lay_tu_trang_huy_hieu_cong_ca_ba() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "chat-unread");
    link_and_connect(&harness);
    server.notice("n-1", "notification", false);
    chat_notice(&server, "c-1", "chat", "/dashboard#chat/c-9");
    wait_until("có hai mục", 5, || harness.core().unread_total() == 2);
    // Trang chat chưa báo: số trang chat báo lần trước (chưa từng: 0) cộng tin chat MỚI tới trong lần chạy này; không đếm kho cục bộ.
    let snapshot = harness.core().snapshot();
    assert_eq!((snapshot.chat_unread.internal, snapshot.chat_unread.work, snapshot.badge_total), (1, 0, 2));
    harness.core().send(Command::Bridge(BridgeMessage::Unread { internal: 4, work: 2 }));
    wait_until("số của trang chat", 3, || harness.core().snapshot().badge_total == 7);
    let json = serde_json::to_value(harness.core().snapshot()).unwrap();
    assert_eq!(json["chatUnread"], json!({"internal": 4, "work": 2, "live": true}));
    assert_eq!(json["badgeTotal"], 7);
}

#[test]
fn toast_chat_mo_khung_dung_doan_va_khong_bao_doan_dang_doc() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "chat-toast");
    link_and_connect(&harness);
    harness.core().send(Command::Bridge(BridgeMessage::Active { target: internal("c-1"), visible: true }));
    harness.core().send(Command::ChatFocus(true));
    std::thread::sleep(Duration::from_millis(100));
    chat_notice(&server, "m-1", "chat", "/dashboard#chat/c-1");
    chat_notice(&server, "m-2", "chat", "/dashboard#chat/c-2");
    chat_notice(&server, "m-3", "work_chat", "/dashboard#chat/work/PR%3A7");
    wait_until("ba tin vào danh sách", 5, || harness.core().unread_total() == 3);
    std::thread::sleep(Duration::from_millis(200));
    let chat_toasts = || harness.toasts().into_iter().filter(|t| t.title.starts_with("Tin ") || t.title == "Duyệt").collect::<Vec<_>>();
    let toasts = chat_toasts();
    assert_eq!(toasts.len(), 2, "không báo tin của đoạn đang đọc: {toasts:?}");
    assert_eq!(toasts[0].target, ToastTarget::Chat(internal("c-2")));
    assert_eq!(toasts[1].target, ToastTarget::Chat(ChatTarget { tab: ChatTab::Work, conversation: None, work: Some("PR:7".into()) }));
    // Khung mất chọn (người dùng sang ứng dụng khác): đoạn đang mở vẫn được báo.
    harness.core().send(Command::ChatFocus(false));
    std::thread::sleep(Duration::from_millis(100));
    chat_notice(&server, "m-4", "chat", "/dashboard#chat/c-1");
    wait_until("toast thứ ba", 5, || chat_toasts().len() == 3);
    // (Toast chuông giữ đích `Link` như cũ: xem `lien_ket_xong_thi_bao_san_sang_roi_nhan_thong_bao_dung_luat`.)
}

#[test]
fn bam_dong_chat_mo_khung_bam_dong_chuong_mo_trinh_duyet() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "chat-open");
    link_and_connect(&harness);
    chat_notice(&server, "c-1", "work_chat", "/dashboard#chat/work/item-1");
    server.notice("n-1", "notification", false);
    wait_until("hai mục", 5, || harness.core().unread_total() == 2);
    // Bỏ địa chỉ trang xác nhận đã mở lúc liên kết.
    harness.rec.opened.lock().unwrap().clear();
    harness.core().send(Command::OpenNotice("c-1".into()));
    wait_until("mở khung chat", 3, || harness.rec.chats.lock().unwrap().len() == 1);
    assert_eq!(harness.rec.chats.lock().unwrap()[0], ChatTarget { tab: ChatTab::Work, conversation: None, work: Some("item-1".into()) });
    assert!(harness.rec.opened.lock().unwrap().is_empty(), "không mở trình duyệt");
    harness.core().send(Command::OpenNotice("n-1".into()));
    wait_until("mở web", 3, || harness.rec.opened.lock().unwrap().len() == 1);
    assert_eq!(harness.rec.opened.lock().unwrap()[0], format!("{}/dashboard#x/n-1", server.base()));
    assert_eq!(harness.core().unread_total(), 0);
}

#[test]
fn trang_chat_xin_mo_ngoai_chi_nhan_dia_chi_hop_le() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "chat-external", Some(TOKEN));
    for url in ["javascript:alert(1)", "file:///C:/Windows/win.ini", "//evil.test/x"] {
        harness.core().send(Command::Bridge(BridgeMessage::OpenExternal(url.into())));
    }
    harness.core().send(Command::Bridge(BridgeMessage::OpenExternal("/workspace#PR-1".into())));
    harness.core().send(Command::Bridge(BridgeMessage::OpenExternal("https://example.com/a".into())));
    wait_until("hai địa chỉ hợp lệ", 3, || harness.rec.opened.lock().unwrap().len() == 2);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(*harness.rec.opened.lock().unwrap(), vec![format!("{}/workspace#PR-1", server.base()), "https://example.com/a".to_owned()]);
}

#[test]
fn go_lien_ket_xoa_phien_web_cua_khung_chat() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "chat-link");
    link_and_connect(&harness);
    assert_eq!(server.state.lock().unwrap().poll_bodies[0]["os"], "windows 11 (23H2, build 22631.4460)");
    harness.core().send(Command::Bridge(BridgeMessage::Unread { internal: 3, work: 1 }));
    harness.core().send(Command::Unlink);
    wait_until("đã gỡ", 5, || !harness.core().is_linked());
    assert!(harness.rec.chat_resets.load(Ordering::SeqCst) >= 1);
    let snapshot = harness.core().snapshot();
    assert_eq!((snapshot.chat_unread.internal, snapshot.chat_unread.work), (0, 0), "số của tài khoản cũ bị bỏ");
}

#[test]
fn ghim_vi_tri_bieu_tuong_co_khung_duoc_luu() {
    let server = Server::start(|_| {});
    let mut harness = Harness::new(&server, "panel-settings");
    let place = erp_assistant::geometry::BubblePlace { monitor: "DISPLAY1".into(), fx: 1.0, fy: 0.3 };
    let size = erp_assistant::geometry::PanelSize { w: 900.0, h: 700.0, x: Some(40.0), y: Some(60.0), zoomed: true };
    harness.core().send(Command::SetPinned(true));
    harness.core().send(Command::SaveBubble(place.clone()));
    harness.core().send(Command::SavePanelSize { key: "DISPLAY1@150".into(), size });
    wait_until("đã ghi", 3, || harness.core().settings().panel_sizes.len() == 1);
    harness.restart(&server);
    let settings = harness.core().settings();
    assert!(settings.pinned);
    assert_eq!(settings.bubble, Some(place));
    assert_eq!(settings.panel_sizes.get("DISPLAY1@150"), Some(&size));
}

const INSTALLER: &[u8] = b"MZ\x90\x00 bo cai gia cua tro ly";

#[test]
fn tu_cap_nhat_tai_kiem_sha_roi_cho_ranh_moi_cai() {
    let server = Server::start(|srv| {
        srv.installer = INSTALLER.to_vec();
        srv.latest = Some(json!({"version": "999.0.0", "sha256": erp_assistant::update::sha256_hex(INSTALLER), "size": INSTALLER.len()}));
    });
    let harness = Harness::new(&server, "update");
    wait_until("đã tải bộ cài", 5, || server.state.lock().unwrap().installer_queries.len() == 1);
    assert_eq!(server.state.lock().unwrap().installer_queries[0], "", "bộ cài chung, không kèm mã");
    std::thread::sleep(Duration::from_millis(400));
    assert!(harness.rec.updates.lock().unwrap().is_empty(), "người dùng đang dùng máy: chưa cài");
    let notices: Vec<_> = harness.toasts().into_iter().filter(|t| t.title.contains("bản mới 999.0.0")).collect();
    assert_eq!(notices.len(), 1, "báo ngay một lần khi đã tải bản mới");
    assert_eq!(notices[0].target, ToastTarget::List);
    harness.rec.idle.store(130, Ordering::SeqCst);
    wait_until("cài khi rảnh", 3, || harness.rec.updates.lock().unwrap().len() == 1);
    let (path, bytes) = harness.rec.updates.lock().unwrap()[0].clone();
    assert_eq!(bytes, INSTALLER);
    assert_eq!(path, harness.dir.join("erp-assistant.update.exe"));
}

#[test]
fn sai_sha_hoac_khong_moi_hon_thi_khong_cai() {
    let server = Server::start(|srv| {
        srv.installer = INSTALLER.to_vec();
        srv.latest = Some(json!({"version": "999.0.0", "sha256": "0".repeat(64)}));
    });
    let harness = Harness::new(&server, "update-bad-sha");
    harness.rec.idle.store(9999, Ordering::SeqCst);
    wait_until("đã tải", 5, || server.state.lock().unwrap().installer_queries.len() == 1);
    std::thread::sleep(Duration::from_millis(400));
    assert!(harness.rec.updates.lock().unwrap().is_empty());
    assert!(!harness.dir.join("erp-assistant.update.exe").exists(), "không giữ tệp sai mã băm");

    let server = Server::start(|srv| {
        srv.installer = INSTALLER.to_vec();
        srv.latest = Some(json!({"version": erp_assistant::model::APP_VERSION, "sha256": erp_assistant::update::sha256_hex(INSTALLER)}));
    });
    let harness = Harness::new(&server, "update-same");
    harness.rec.idle.store(9999, Ordering::SeqCst);
    wait_until("đã hỏi bản mới nhất", 5, || server.state.lock().unwrap().latest_hits == 1);
    std::thread::sleep(Duration::from_millis(300));
    assert!(server.state.lock().unwrap().installer_queries.is_empty(), "cùng phiên bản: không tải");
    assert!(harness.rec.updates.lock().unwrap().is_empty());
}

#[test]
fn vua_cap_nhat_thi_hien_dong_da_cap_nhat_mot_lan() {
    let server = Server::start(|_| {});
    let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-updated-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("settings.json"), br#"{"lastRunVersion": "0.0.1"}"#).unwrap();
    let mut harness = Harness::start(&server, dir, None);
    let snapshot = harness.core().snapshot();
    assert_eq!(snapshot.updated_to.as_deref(), Some(erp_assistant::model::APP_VERSION));
    assert_eq!(snapshot.update.current, erp_assistant::model::APP_VERSION);
    harness.core().send(Command::DismissUpdated);
    wait_until("đóng dòng đã cập nhật", 3, || harness.core().snapshot().updated_to.is_none());
    // Mở lại app (cùng bản): không hiện nữa.
    harness.restart(&server);
    assert_eq!(harness.core().snapshot().updated_to, None);
}

#[test]
fn da_thu_cai_ban_do_ma_van_chay_ban_cu_thi_khong_tu_thu_lai_chi_khi_bam_kiem_tra() {
    let server = Server::start(|srv| {
        srv.installer = INSTALLER.to_vec();
        srv.latest = Some(json!({"version": "999.0.0", "sha256": erp_assistant::update::sha256_hex(INSTALLER)}));
    });
    let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-loop-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
    std::fs::create_dir_all(&dir).unwrap();
    // Lần trước đã tải bản 999.0.0 và chạy bộ cài, nhưng bộ cài không đè được (vd tệp thực ra không mới hơn).
    std::fs::write(dir.join("settings.json"), br#"{"updateAttempted": "999.0.0"}"#).unwrap();
    let harness = Harness::start(&server, dir, None);
    harness.rec.idle.store(9999, Ordering::SeqCst);
    wait_until("đã hỏi bản mới nhất", 5, || server.state.lock().unwrap().latest_hits == 1);
    std::thread::sleep(Duration::from_millis(300));
    assert!(server.state.lock().unwrap().installer_queries.is_empty(), "không tự tải lại bản đã thử");
    let status = harness.core().snapshot().update;
    assert_eq!((status.view.state, status.view.latest.as_deref()), ("failed", Some("999.0.0")));
    // Người dùng bấm "Kiểm tra bản mới": thử lại ngay, cài ngay (không chờ rảnh).
    harness.rec.idle.store(0, Ordering::SeqCst);
    harness.core().send(Command::CheckUpdate);
    wait_until("cài khi bấm kiểm tra", 5, || harness.rec.updates.lock().unwrap().len() == 1);
    assert_eq!(harness.core().settings().update_attempted.as_deref(), Some("999.0.0"));
}

#[test]
fn bam_kiem_tra_ban_moi_khi_da_moi_nhat() {
    let server = Server::start(|srv| {
        srv.latest = Some(json!({"version": erp_assistant::model::APP_VERSION, "sha256": erp_assistant::update::sha256_hex(INSTALLER)}));
    });
    let harness = Harness::new(&server, "update-check-now");
    wait_until("lần kiểm tự động", 5, || server.state.lock().unwrap().latest_hits == 1);
    wait_until("đã mới nhất", 3, || harness.core().snapshot().update.view.state == "upToDate");
    harness.core().send(Command::CheckUpdate);
    wait_until("kiểm ngay", 3, || server.state.lock().unwrap().latest_hits == 2);
    wait_until("vẫn mới nhất", 3, || harness.core().snapshot().update.view.state == "upToDate");
    assert!(server.state.lock().unwrap().installer_queries.is_empty());
    let json = serde_json::to_value(harness.core().snapshot()).unwrap();
    assert_eq!(json["update"]["current"], erp_assistant::model::APP_VERSION);
    assert_eq!(json["update"]["latest"], erp_assistant::model::APP_VERSION);
    assert_eq!(json["update"]["state"], "upToDate");
}

// ---------------------------------------------------------------- giai đoạn 2: xử lý hồ sơ quy trình trong khung

#[test]
fn thong_bao_ho_so_quy_trinh_mo_trang_xu_ly_trong_khung() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "case-open");
    link_and_connect(&harness);
    harness.rec.opened.lock().unwrap().clear();
    let case = json!({"id": "p-1", "category": "notification", "title": "Hồ sơ chờ bạn duyệt", "link": "/procedures/instances/PI-77", "occurredAt": "2026-12-03T10:42:00.000Z", "alert": true});
    let other = json!({"id": "p-2", "category": "notification", "title": "Lịch điều xe", "link": "/modules/fleet#trip/9", "occurredAt": "2026-12-03T10:43:00.000Z", "alert": false});
    let same_case = json!({"id": "p-3", "category": "notification", "title": "Nhắc lại", "link": "/modules/procedure#workspace/PI-77", "occurredAt": "2026-12-03T10:44:00.000Z", "alert": false});
    server.send_event("assistant.notice", case);
    server.send_event("assistant.notice", other);
    server.send_event("assistant.notice", same_case);
    wait_until("ba thông báo", 5, || harness.core().unread_total() == 3);
    wait_until("toast hồ sơ", 3, || harness.toasts().iter().any(|t| t.title == "Hồ sơ chờ bạn duyệt"));
    let toast = harness.toasts().into_iter().find(|t| t.title == "Hồ sơ chờ bạn duyệt").unwrap();
    // Đích của toast/thông báo là TRANG nhúng (mục 6 của docs/desktop-assistant.md), không còn là mã hồ sơ trơn.
    let case_page = erp_assistant::chat::case_path("PI-77");
    assert_eq!(toast.target, ToastTarget::Case(case_page.clone()), "bấm toast: sổ khung ở trang xử lý");

    harness.core().send(Command::OpenNotice("p-1".into()));
    wait_until("mở hồ sơ trong khung", 3, || harness.rec.cases.lock().unwrap().len() == 1);
    assert_eq!(harness.rec.cases.lock().unwrap()[0], case_page);
    assert!(harness.rec.opened.lock().unwrap().is_empty(), "không mở trình duyệt");
    // Loại khác (trang phân hệ): cũng mở trang nhúng trong khung, không mở trình duyệt.
    harness.core().send(Command::OpenNotice("p-2".into()));
    wait_until("mở trang phân hệ trong khung", 3, || harness.rec.cases.lock().unwrap().len() == 2);
    let fleet_page = match erp_assistant::route::route_link("/modules/fleet#trip/9") {
        erp_assistant::route::NoticeRoute::Page(page) => page,
        other => panic!("điều xe phải mở trang nhúng: {other:?}"),
    };
    assert_eq!(harness.rec.cases.lock().unwrap()[1], fleet_page);
    assert!(harness.rec.opened.lock().unwrap().is_empty(), "không mở trình duyệt");

    // Trang xử lý xin phiên riêng (không chặn khung chat), `next` là trang hồ sơ.
    harness.core().send(Command::ChatSession { next: erp_assistant::chat::case_path("PI-77") });
    harness.core().send(Command::ChatSession { next: "/desktop/chat?embed=1&tab=internal".into() });
    wait_until("trang hồ sơ nhận địa chỉ đổi mã", 5, || harness.rec.case_loads.lock().unwrap().len() == 1);
    wait_until("khung chat cũng nhận", 5, || harness.rec.chat_loads.lock().unwrap().len() == 1);
    let nexts: Vec<Value> = server.state.lock().unwrap().web_sessions.iter().map(|(_, body)| body["next"].clone()).collect();
    assert!(nexts.contains(&json!("/modules/procedure/desktop/xu-ly/PI-77?embed=1")), "{nexts:?}");

    // Xử lý xong: mọi thông báo của hồ sơ đó thành đã đọc, thông báo khác giữ nguyên.
    harness.core().send(Command::Bridge(BridgeMessage::CaseDone { instance_id: "PI-77".into(), action: Some("approve".into()) }));
    wait_until("đánh dấu đã đọc", 3, || harness.core().unread_total() == 0);
}

#[test]
fn link_hop_trong_thong_bao_va_tu_trang_chat_mo_cua_so_hop_rieng() {
    let server = Server::start(|_| {});
    let harness = Harness::new(&server, "meeting-open");
    link_and_connect(&harness);
    harness.rec.opened.lock().unwrap().clear();
    let invite = json!({"id": "m-1", "category": "notification", "title": "Mời họp giao ban", "link": "/meet/K3M9X2TQ7D4H", "occurredAt": "2026-12-06T01:00:00.000Z", "alert": true});
    server.send_event("assistant.notice", invite);
    wait_until("thông báo họp", 5, || harness.core().unread_total() == 1);
    wait_until("toast họp", 3, || harness.toasts().iter().any(|t| t.title == "Mời họp giao ban"));
    let toast = harness.toasts().into_iter().find(|t| t.title == "Mời họp giao ban").unwrap();
    assert_eq!(toast.target, ToastTarget::Meeting("k3m9x2tq7d4h".into()), "bấm toast: cửa sổ họp riêng, mã chuẩn hoá");
    // Bấm dòng trong danh sách.
    harness.core().send(Command::OpenNotice("m-1".into()));
    wait_until("mở cửa sổ họp", 3, || harness.rec.meetings.lock().unwrap().len() == 1);
    assert_eq!(harness.rec.meetings.lock().unwrap()[0], "k3m9x2tq7d4h");
    // Liên kết tuyệt đối từ trang chat (`open-external`).
    harness.core().send(Command::Bridge(BridgeMessage::OpenExternal(format!("{}/meet/z9y8x7w6v5u4", server.base()))));
    wait_until("mở họp từ liên kết trang", 3, || harness.rec.meetings.lock().unwrap().len() == 2);
    assert_eq!(harness.rec.meetings.lock().unwrap()[1], "z9y8x7w6v5u4");
    assert!(harness.rec.opened.lock().unwrap().is_empty(), "không mở trình duyệt");
    assert!(harness.rec.cases.lock().unwrap().is_empty(), "không mở trang xử lý");
}

#[test]
fn trang_ho_so_xin_phien_loi_thi_mo_trinh_duyet_khong_thu_lai() {
    let server = Server::start(|srv| srv.web_session_status = 500);
    let harness = Harness::with_token(&server, "case-error", Some(TOKEN));
    harness.core().send(Command::ChatSession { next: erp_assistant::chat::case_path("PI-1") });
    wait_until("báo lỗi trang hồ sơ", 5, || harness.rec.case_errors.lock().unwrap().len() == 1);
    assert_eq!(harness.rec.case_errors.lock().unwrap()[0], "/modules/procedure/desktop/xu-ly/PI-1?embed=1");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(server.state.lock().unwrap().web_sessions.len(), 1, "không tự thử lại");
    assert!(harness.core().is_linked());
}

// ---------------------------------------------------------------- chuyển tài khoản: hỏi xác nhận, không đổi lặng lẽ

/// Máy đang liên kết với tài khoản `u-old` (khoá cũ còn hiệu lực), có thông báo của tài khoản cũ trên máy.
fn linked_as_old(server: &Server, name: &str) -> (Harness, String) {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-{name}-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("settings.json"), r#"{"accountName": "Tài khoản cũ", "accountId": "u-old"}"#.as_bytes()).unwrap();
    let harness = Harness::start(server, dir, Some(&old));
    wait_until("nối bằng khoá cũ", 10, || harness.core().snapshot().connected);
    server.notice("old-1", "chat", false);
    wait_until("có thông báo của tài khoản cũ", 5, || harness.core().unread_total() == 1);
    (harness, old)
}

fn owner(id: &str, name: &str) -> Value {
    json!({"userId": id, "userName": name})
}

#[test]
fn tai_khoan_khac_thi_hoi_khong_doi_gi_cho_toi_khi_chon() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
    });
    let (harness, old) = linked_as_old(&server, "switch-ask");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hiện câu hỏi", 5, || harness.core().snapshot().switch_request.is_some());
    let request = harness.core().snapshot().switch_request.unwrap();
    assert_eq!((request.from.as_str(), request.to.as_str()), ("Tài khoản cũ", "Trần Thị B"));
    assert!(harness.rec.panel_requests.load(Ordering::SeqCst) >= 1, "sổ khung ra để người dùng thấy câu hỏi");
    std::thread::sleep(Duration::from_millis(600));
    // Chưa đổi gì: không đổi mã, giữ khoá/danh sách/tên, không gỡ máy, không xoá phiên chat.
    {
        let srv = server.state.lock().unwrap();
        assert_eq!((srv.polls, srv.revokes.len(), srv.describes), (0, 0, 1));
    }
    assert_eq!(harness.tokens.load().as_deref(), Some(old.as_str()));
    assert_eq!(harness.core().unread_total(), 1);
    assert!(harness.core().is_linked());
    assert_eq!(harness.rec.chat_resets.load(Ordering::SeqCst), 0);
    let json = serde_json::to_value(harness.core().snapshot()).unwrap();
    assert_eq!(json["switchRequest"], json!({"from": "Tài khoản cũ", "to": "Trần Thị B"}));
}

#[test]
fn chon_chuyen_thi_doi_ma_go_may_cu_xoa_phien_va_danh_sach_cu() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
        srv.token_user_id = Some("u-new".into());
    });
    let (harness, old) = linked_as_old(&server, "switch-accept");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hiện câu hỏi", 5, || harness.core().snapshot().switch_request.is_some());
    harness.core().send(Command::ConfirmSwitch(true));
    wait_until("đã thay khoá", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    wait_until("nối bằng khoá mới", 10, || harness.core().snapshot().connected && harness.core().snapshot().switch_request.is_none());
    assert_eq!(server.state.lock().unwrap().polls, 1, "đúng một lần đổi mã");
    wait_until("gỡ máy khỏi tài khoản cũ bằng khoá cũ", 5, || !server.state.lock().unwrap().revokes.is_empty());
    assert_eq!(server.state.lock().unwrap().revokes, vec![old]);
    assert_eq!(harness.core().unread_total(), 0, "danh sách của tài khoản cũ đã xoá khỏi bộ nhớ");
    assert!(harness.rec.chat_resets.load(Ordering::SeqCst) >= 1, "xoá phiên web/cookie của khung chat cũ");
    // ...và trên đĩa.
    let on_disk = std::fs::read_to_string(harness.dir.join("notices.json")).unwrap_or_default();
    assert!(!on_disk.contains("old-1"), "danh sách cũ không còn trên đĩa: {on_disk}");
    assert_eq!(harness.core().settings().account_id.as_deref(), Some("u-new"));
    assert_eq!(harness.core().snapshot().account_name.as_deref(), Some("Nguyễn Văn A"));
}

#[test]
fn chon_giu_nhu_cu_thi_khong_doi_gi_va_bo_ma() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
    });
    let (harness, old) = linked_as_old(&server, "switch-decline");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hiện câu hỏi", 5, || harness.core().snapshot().switch_request.is_some());
    harness.core().send(Command::ConfirmSwitch(false));
    wait_until("đóng câu hỏi", 5, || harness.core().snapshot().switch_request.is_none());
    std::thread::sleep(Duration::from_millis(600));
    {
        let srv = server.state.lock().unwrap();
        assert_eq!((srv.polls, srv.revokes.len()), (0, 0));
    }
    assert_eq!(harness.tokens.load().as_deref(), Some(old.as_str()));
    assert_eq!(harness.core().unread_total(), 1);
    assert_eq!(harness.rec.chat_resets.load(Ordering::SeqCst), 0);
    // Trả lời "Chuyển" khi không còn câu hỏi: không làm gì (không đổi nhầm).
    harness.core().send(Command::ConfirmSwitch(true));
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(server.state.lock().unwrap().polls, 0);
}

#[test]
fn cung_tai_khoan_thi_lien_ket_lai_im_lang() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-old", "Tài khoản cũ"));
        srv.token_user_id = Some("u-old".into());
    });
    let (harness, _) = linked_as_old(&server, "switch-same");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("đã thay khoá", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    assert!(harness.core().snapshot().switch_request.is_none(), "không hỏi");
    assert_eq!(server.state.lock().unwrap().polls, 1);
}

#[test]
fn im_lang_it_hoac_chua_lien_ket_thi_khong_hoi_du_tai_khoan_khac() {
    // IT: `--install --silent --link-code` (quiet) đè thẳng.
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
    });
    let (harness, _) = linked_as_old(&server, "switch-silent");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: true });
    wait_until("đã thay khoá", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    assert!(harness.core().snapshot().switch_request.is_none());
    assert_eq!(server.state.lock().unwrap().describes, 0, "không cần hỏi server mã của ai");
    // Máy chưa liên kết (tệp có mã trong tên): liên kết luôn.
    let server = Server::start(|srv| srv.describe = Some(owner("u-new", "Trần Thị B")));
    let harness = Harness::new(&server, "switch-fresh");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("đã liên kết", 10, || harness.core().is_linked());
    assert!(harness.core().snapshot().switch_request.is_none());
    assert_eq!(harness.rec.panel_requests.load(Ordering::SeqCst), 0);
    assert_eq!(server.state.lock().unwrap().describes, 0);
}

#[test]
fn server_chua_mo_ta_duoc_ma_thi_van_hoi_ghi_tai_khoan_moi() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| srv.extra_tokens.push(old.clone()));
    let (harness, _) = linked_as_old(&server, "switch-unknown");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hiện câu hỏi", 5, || harness.core().snapshot().switch_request.is_some());
    assert_eq!(harness.core().snapshot().switch_request.unwrap().to, "tài khoản mới");
    assert_eq!(server.state.lock().unwrap().polls, 0);
}

#[test]
fn gap_ma_moi_khi_dang_cho_thi_thay_ma_cho_va_khong_lo_ma_ra_nhat_ky() {
    let log = log_path();
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
    });
    let (harness, _) = linked_as_old(&server, "switch-twice");
    harness.core().send(Command::LinkWithCode { code: Secret::new("ma-lien-ket-thu-nhat-0001"), quiet: false });
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hiện câu hỏi", 5, || harness.core().snapshot().switch_request.is_some());
    wait_until("hai lần mô tả", 5, || server.state.lock().unwrap().describes == 2);
    harness.core().send(Command::ConfirmSwitch(true));
    wait_until("đổi mã", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    let srv = server.state.lock().unwrap();
    assert_eq!(srv.polls, 1, "chỉ đổi MỘT mã (mã mới nhất)");
    assert_eq!(srv.poll_bodies[0]["deviceCode"], DEVICE_CODE);
    drop(srv);
    let text = std::fs::read_to_string(&log).unwrap_or_default();
    for secret in [DEVICE_CODE, "ma-lien-ket-thu-nhat-0001", TOKEN] {
        assert!(!text.contains(secret), "nhật ký chứa bí mật");
    }
}

#[test]
fn mo_ta_ma_chi_co_user_id_thi_hoi_ghi_tai_khoan_moi_va_cung_id_thi_im_lang() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    // userName vắng (server tra tên lỗi): khác userId → hỏi, ghi "tài khoản mới".
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(json!({"userId": "u-new"}));
    });
    let (harness, _) = linked_as_old(&server, "switch-id-only");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hiện câu hỏi", 5, || harness.core().snapshot().switch_request.is_some());
    let request = harness.core().snapshot().switch_request.unwrap();
    assert_eq!((request.from.as_str(), request.to.as_str()), ("Tài khoản cũ", "tài khoản mới"));
    // Cùng userId (dù thiếu userName): liên kết lại im lặng.
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(json!({"userId": "u-old"}));
        srv.token_user_id = Some("u-old".into());
    });
    let (harness, _) = linked_as_old(&server, "switch-id-same");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("đã thay khoá", 10, || harness.tokens.load().as_deref() == Some(TOKEN));
    assert!(harness.core().snapshot().switch_request.is_none());
    // Mã sai/hết hạn (404): không tiêu thụ gì, vẫn hỏi.
    assert_eq!(server.state.lock().unwrap().describes, 1);
}

#[test]
fn hop_hoi_hien_ngay_khi_mo_ta_cham_roi_cap_nhat_ten() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
        srv.describe_delay_ms = 1200;
    });
    let (harness, _) = linked_as_old(&server, "switch-fast-prompt");
    let started = Instant::now();
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hộp hiện ngay", 2, || harness.core().snapshot().switch_request.is_some());
    assert!(started.elapsed() < Duration::from_millis(600), "hộp hiện sau {:?}", started.elapsed());
    assert_eq!(harness.core().snapshot().switch_request.unwrap().to, "tài khoản mới");
    assert!(harness.rec.panel_requests.load(Ordering::SeqCst) >= 1);
    wait_until("tên cập nhật khi mô tả về", 5, || harness.core().snapshot().switch_request.is_some_and(|r| r.to == "Trần Thị B"));
}

#[test]
fn mo_ta_qua_3_giay_thi_bo_qua_van_chuyen_duoc() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
        srv.describe_delay_ms = 6000;
    });
    let (harness, _) = linked_as_old(&server, "switch-describe-timeout");
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hộp hiện", 2, || harness.core().snapshot().switch_request.is_some());
    // Bấm Chuyển trước khi mô tả về: chuyển ngay, mô tả về muộn thì bỏ.
    harness.core().send(Command::ConfirmSwitch(true));
    wait_until("đã thay khoá", 5, || harness.tokens.load().as_deref() == Some(TOKEN));
    assert!(harness.core().snapshot().switch_request.is_none());
}

#[test]
fn bam_chuyen_doi_ma_ngay_va_noi_realtime_moi_ngay() {
    let old = "khoa-cu-con-hieu-luc-0000".to_owned();
    let server = Server::start(|srv| {
        srv.extra_tokens.push(old.clone());
        srv.describe = Some(owner("u-new", "Trần Thị B"));
        srv.token_user_id = Some("u-new".into());
    });
    let (harness, _) = linked_as_old(&server, "switch-fast");
    // Hộp thư của tài khoản mới trên server.
    server.state.lock().unwrap().missed = (0..3).map(|i| notice_seq(i, "notification")).collect();
    harness.core().send(Command::LinkWithCode { code: Secret::new(DEVICE_CODE), quiet: false });
    wait_until("hộp hiện", 5, || harness.core().snapshot().switch_request.as_ref().is_some_and(|r| r.to == "Trần Thị B"));
    let connects = server.state.lock().unwrap().ws_connects;
    let started = Instant::now();
    harness.core().send(Command::ConfirmSwitch(true));
    wait_until("đổi mã", 3, || harness.tokens.load().as_deref() == Some(TOKEN));
    assert!(started.elapsed() < Duration::from_millis(1500), "đổi mã không chờ nhịp hỏi: {:?}", started.elapsed());
    wait_until("đã kết nối bằng khoá mới", 5, || {
        let snapshot = harness.core().snapshot();
        snapshot.connection == "connected" && server.state.lock().unwrap().ws_auths.last().is_some_and(|a| a["deviceToken"] == TOKEN)
    });
    assert!(started.elapsed() < Duration::from_millis(3000), "nối realtime mới ngay: {:?}", started.elapsed());
    assert!(server.state.lock().unwrap().ws_connects > connects);
    // Nạp thông báo bỏ lỡ của tài khoản mới (danh sách cũ đã xoá).
    wait_until("bù thông báo của tài khoản mới", 5, || harness.core().unread_total() == 3);
}

#[test]
fn trang_thai_ket_noi_dang_ket_noi_roi_da_ket_noi_va_noi_lai_ngay_khi_thuc_day() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "reconnect", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connection == "connected");
    let before = server.state.lock().unwrap().ws_connects;
    // Máy thức dậy: bỏ socket cũ, nối lại ngay (không chờ backoff).
    harness.core().send(Command::Reconnect { force: true });
    wait_until("nối lại", 3, || server.state.lock().unwrap().ws_connects > before);
    wait_until("đã kết nối lại", 5, || harness.core().snapshot().connection == "connected");
    // Đang kết nối tốt mà Windows báo có mạng: không làm gì.
    let before = server.state.lock().unwrap().ws_connects;
    harness.core().send(Command::Reconnect { force: false });
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(server.state.lock().unwrap().ws_connects, before);
    // Mất kết nối rồi có mạng lại: nối lại ngay.
    server.drop_connections();
    wait_until("mất kết nối", 5, || harness.core().snapshot().connection == "offline");
    let before = server.state.lock().unwrap().ws_connects;
    harness.core().send(Command::Reconnect { force: false });
    wait_until("nối lại ngay khi có mạng", 2, || server.state.lock().unwrap().ws_connects > before);
}

// ---------------------------------------------------------------- thông báo CŨ (trước khi liên kết) và trạng thái đã đọc (hợp đồng 3b)

fn old_notice(i: u64, secs_ago: u64, read: bool) -> Value {
    let mut value = json!({
        "id": format!("old-{i}"), "category": "notification", "title": format!("Thông báo cũ {i}"), "body": "",
        "link": format!("/dashboard#x/old-{i}"), "occurredAt": erp_assistant::clock::iso_from_secs(erp_assistant::clock::now_secs() - secs_ago),
    });
    if read {
        value["read"] = json!(true);
    }
    value
}

#[test]
fn lan_dau_lien_ket_nhan_50_muc_cu_30_da_doc_khong_toast_khong_tom_tat() {
    // 50 chuông cũ (cũ → mới), 30 mục đầu đã đọc trên web; một nửa trong 24 giờ.
    let missed: Vec<Value> = (0..50).map(|i| old_notice(i, (50 - i) * 3600, i < 30)).collect();
    let server = Server::start(|srv| {
        srv.missed = missed;
        srv.page_size = 20;
    });
    let harness = Harness::new(&server, "old-first-sync");
    link_and_connect(&harness);
    wait_until("bù đủ 50 mục", 10, || harness.core().snapshot().categories[0].unread == 20);
    std::thread::sleep(Duration::from_millis(500));
    let snapshot = harness.core().snapshot();
    assert_eq!(snapshot.categories[0].unread, 20, "chỉ 20 mục chưa đọc");
    assert_eq!(snapshot.badge_total, 20);
    assert!(snapshot.quiet_seq > 0, "thay đổi số là phần bù lặng lẽ (không rung)");
    let toasts = harness.toasts();
    assert!(toasts.iter().all(|t| !t.body.starts_with("Bạn có") && !t.title.starts_with("Thông báo cũ")), "không toast từng mục, không tóm tắt: {toasts:?}");
    // Sắp theo thời gian phát sinh: mới nhất ở đầu.
    assert_eq!(snapshot.categories[0].items[0].id, "old-49");
    assert!(snapshot.categories[0].items.iter().take(20).all(|i| !i.read));

    // Tin mới thật qua socket sau đó: vẫn toast như cũ.
    let quiet = snapshot.quiet_seq;
    server.notice("live-1", "notification", true);
    wait_until("toast tin mới", 5, || harness.toasts().iter().any(|t| t.title == "Tiêu đề live-1"));
    assert_eq!(harness.core().snapshot().categories[0].unread, 21);
    assert_eq!(harness.core().snapshot().quiet_seq, quiet, "tin mới thật không phải phần bù lặng lẽ (được rung)");
}

#[test]
fn muc_da_co_tren_may_thanh_da_doc_khi_server_bao_va_tom_tat_chi_dem_moi_chua_doc() {
    let server = Server::start(|_| {});
    // Máy đã có c0..c4 (chưa đọc), con trỏ ở c2: lần bù trả lại c3, c4 với read = true (đọc trên web sau đó),
    // kèm 2 mục mới chưa đọc trong 24 giờ, 1 mục mới đã đọc, 1 mục chưa đọc nhưng cũ 3 ngày.
    {
        let mut srv = server.state.lock().unwrap();
        let mut c3 = notice_seq(3, "chat");
        c3["read"] = json!(true);
        let mut c4 = notice_seq(4, "chat");
        c4["read"] = json!(true);
        srv.missed = vec![notice_seq(2, "chat"), c3, c4, old_notice(1, 600, false), old_notice(2, 300, false), old_notice(3, 200, true), old_notice(4, 3 * 86_400, false)];
    }
    let harness = Harness::with_store(&server, "read-sync", 0..5, "c2");
    wait_until("bù xong", 10, || harness.core().snapshot().categories[0].unread == 3);
    let chat = harness.core().snapshot().categories.iter().find(|c| c.id == "chat").unwrap().clone();
    assert_eq!(chat.unread, 3, "c3, c4 chuyển sang đã đọc, c0..c2 giữ chưa đọc");
    wait_until("tóm tắt", 5, || harness.toasts().iter().any(|t| t.body.starts_with("Bạn có")));
    let summary: Vec<String> = harness.toasts().iter().filter(|t| t.body.starts_with("Bạn có")).map(|t| t.body.clone()).collect();
    assert_eq!(summary, vec!["Bạn có 2 thông báo mới".to_owned()], "chỉ đếm mục chưa đọc trong 24 giờ");
    // Một chiều: server gửi lại c3 chưa đọc cũng không biến thành chưa đọc.
    harness.core().send(Command::Realtime(erp_assistant::realtime::Event::Notice(serde_json::from_value(notice_seq(3, "chat")).unwrap())));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(harness.core().snapshot().categories.iter().find(|c| c.id == "chat").unwrap().unread, 3);
}

#[test]
fn doc_trong_tro_ly_bao_len_server_theo_ma_va_theo_ca_muc() {
    let server = Server::start(|_| {});
    let harness = Harness::with_token(&server, "read-up", Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    server.notice("n-1", "chat", true);
    server.notice("n-2", "chat", true);
    server.notice("n-3", "work_chat", true);
    wait_until("nhận", 5, || harness.core().unread_total() == 3);
    let chat = harness.core().snapshot().categories.iter().find(|c| c.id == "chat").unwrap().items[0].id.clone();
    harness.core().send(Command::MarkRead(chat.clone()));
    wait_until("báo theo mã", 5, || server.state.lock().unwrap().read_posts.iter().any(|b| b["ids"] == json!([chat])));
    // Đọc lại mục đã đọc: không báo thêm.
    harness.core().send(Command::MarkRead(chat));
    harness.core().send(Command::MarkAll(Category::WorkChat));
    wait_until("báo cả mục", 5, || server.state.lock().unwrap().read_posts.iter().any(|b| b["category"] == "work_chat"));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(server.state.lock().unwrap().read_posts.len(), 2, "mỗi lần đổi trạng thái báo đúng một lần");
}

#[test]
fn khoi_dong_dong_bo_da_doc_tu_web_go_muc_server_khong_con_va_bao_len_muc_da_doc_o_may() {
    let server = Server::start(|srv| {
        // c1 đã đọc trên web; c3 không còn trong hộp (việc đã xong); c0 máy đã đọc nhưng server chưa biết.
        srv.state_read = vec!["c1".into()];
        srv.state_removed = vec!["c3".into()];
    });
    let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-state-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut store = erp_assistant::store::NoticeStore::new();
    for i in 0..5 {
        store.insert(serde_json::from_value(notice_seq(i, "chat")).unwrap(), 1);
    }
    store.mark_read("c0");
    store.set_cursor("c4");
    store.save(&dir.join("notices.json")).unwrap();
    let harness = Harness::start(&server, dir, Some(TOKEN));
    wait_until("đồng bộ trạng thái", 10, || {
        let snapshot = harness.core().snapshot();
        let chat = snapshot.categories.iter().find(|c| c.id == "chat").unwrap();
        chat.unread == 2 && !chat.items.iter().any(|i| i.id == "c3")
    });
    assert!(server.state.lock().unwrap().state_calls >= 1);
    wait_until("báo mục đã đọc ở máy", 5, || server.state.lock().unwrap().read_posts.iter().any(|b| b["ids"] == json!(["c0"])));
}

#[test]
fn mo_app_chua_tai_xong_chat_khong_dem_lai_kho_cu_thanh_99_ma_dung_so_chat_bao_lan_truoc() {
    // Kho cục bộ có 150 tin chat chưa đọc (đã đọc ở web/điện thoại nhưng không tới trợ lý); lần trước trang chat báo 3 chưa đọc.
    let server = Server::start(|_| {});
    let dir = std::env::temp_dir().join(format!("erp-assistant-e2e-badge-{}-{}", std::process::id(), erp_assistant::clock::now_millis()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut store = erp_assistant::store::NoticeStore::new();
    for i in 0..150 {
        store.insert(serde_json::from_value(notice_seq(i, "chat")).unwrap(), 1);
    }
    store.set_cursor("c149");
    store.save(&dir.join("notices.json")).unwrap();
    std::fs::write(dir.join("settings.json"), r#"{"chatUnreadLast":[3,1]}"#).unwrap();
    let harness = Harness::start(&server, dir, Some(TOKEN));
    wait_until("đã kết nối", 10, || harness.core().snapshot().connected);
    std::thread::sleep(Duration::from_millis(600));
    let snapshot = harness.core().snapshot();
    assert_eq!((snapshot.chat_unread.internal, snapshot.chat_unread.work, snapshot.chat_unread.live), (3, 1, false), "số lần trước, không phải 150");
    assert_eq!(snapshot.badge_total, 4);
    // Có tin chat mới tới trước khi trang chat báo: cộng thêm 1.
    server.notice("m-new", "chat", true);
    wait_until("cộng tin mới", 5, || harness.core().snapshot().badge_total == 5);
    // Trang chat báo số thật: thay hẳn.
    harness.core().send(Command::Bridge(BridgeMessage::Unread { internal: 0, work: 0 }));
    wait_until("số thật", 3, || harness.core().snapshot().badge_total == 0);
}
