//! Đầu-cuối trên Linux: máy chủ giả nói đúng hợp đồng (`docs/desktop-assistant.md`) ở localhost, bộ điều phối thật chạy với
//! các phần của Windows được thay bằng bản ghi lại.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use erp_assistant::engine::{Command, Core, CoreConfig, CoreDeps, MemoryTokenStore, Platform, ToastSpec, ToastTarget, TokenStore, UiSink};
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
        "link": format!("/dashboard#x/{id}"), "occurredAt": "2026-12-03T10:42:00.000Z", "alert": alert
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
    let callback = |request: &tokio_tungstenite::tungstenite::handshake::server::Request, response| {
        uri = request.uri().to_string();
        Ok(response)
    };
    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else { return };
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
    let (status, response) = match (method, path) {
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
                (200, json!({"status": "approved", "deviceToken": TOKEN, "deviceId": "dev-1", "userName": "Nguyễn Văn A"}))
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
}

impl UiSink for Recorder {
    fn changed(&self) {
        self.changes.fetch_add(1, Ordering::SeqCst);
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
            CoreConfig { base_url: server.base(), dir: dir.clone(), device_name: "TEST-PC".into() },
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
            CoreConfig { base_url: server.base(), dir: self.dir.clone(), device_name: "TEST-PC".into() },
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
    assert_eq!(server.state.lock().unwrap().poll_bodies[0]["os"], "windows");
    assert_eq!(harness.core().snapshot().account_name.as_deref(), Some("Nguyễn Văn A"));

    // Xác thực kèm đúng khoá, loại "assistant", địa chỉ websocket đúng.
    wait_until("server thấy kết nối", 5, || server.state.lock().unwrap().ws_connects >= 1);
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.ws_auths[0]["deviceToken"], TOKEN);
        assert_eq!(srv.ws_auths[0]["kind"], "assistant");
        assert_eq!(srv.ws_uris[0], "/realtime/socket.io/?EIO=4&transport=websocket");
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
    let harness = Harness::with_token(&server, "missed", Some(TOKEN));

    wait_until("bù đủ 5 mục", 10, || harness.core().unread_total() == 5);
    wait_until("thông báo tóm tắt", 10, || harness.toasts().iter().any(|t| t.body == "Bạn có 5 thông báo mới"));
    let toasts = harness.toasts();
    assert_eq!(toasts.len(), 1, "đúng một thông báo tóm tắt, không báo từng mục: {toasts:?}");
    assert_eq!(toasts[0].target, ToastTarget::List);
    {
        let srv = server.state.lock().unwrap();
        assert_eq!(srv.notices_afters, vec![None, Some("m1".into()), Some("m3".into())], "phân trang theo id cuối trang");
    }

    // Nối lại: hỏi tiếp từ id cuối (m4), không có mục mới, không báo thêm.
    server.drop_connections();
    wait_until("nối lại", 15, || server.state.lock().unwrap().ws_connects >= 2);
    wait_until("hỏi bù lần hai", 10, || server.state.lock().unwrap().notices_afters.len() >= 4);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(server.state.lock().unwrap().notices_afters[3], Some("m4".into()));
    assert_eq!(harness.toasts().len(), 1);
    assert_eq!(harness.core().unread_total(), 5);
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
    assert!(harness.toasts().iter().any(|t| t.title == "SVN ERP · Đã gỡ liên kết"));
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
