//! Chat trong trợ lý (hợp đồng mục 5): nhận diện đoạn chat từ đường dẫn của thông báo, cầu nối hai chiều với trang `/desktop/chat`,
//! và luật điều hướng của khung chat. Thuần (không phụ thuộc hệ điều hành) để kiểm thử được.
//!
//! Trang chat là dữ liệu từ xa (KHÔNG tin cậy): mọi tin nhận từ trang đều được kiểm dạng, giới hạn độ dài; trang không thể bắt app
//! mở lệnh, tệp hay địa chỉ không phải http(s).

use serde_json::{json, Value};

use crate::model::{link_url, Category};

/// Các tab của trang `/desktop/chat` (`?tab=internal|work|assistant`). `Assistant`: tab Trợ lý AI (khung chat của Trợ lý nhúng trong
/// trang chat, chỉ có khi tenant có phân hệ Trợ lý — trang báo bằng tin `assistant`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ChatTab {
    Internal,
    Work,
    Assistant,
}

impl ChatTab {
    pub fn as_str(self) -> &'static str {
        match self {
            ChatTab::Internal => "internal",
            ChatTab::Work => "work",
            ChatTab::Assistant => "assistant",
        }
    }

    pub fn parse(text: &str) -> Option<ChatTab> {
        match text {
            "internal" => Some(ChatTab::Internal),
            "work" => Some(ChatTab::Work),
            "assistant" => Some(ChatTab::Assistant),
            _ => None,
        }
    }

    /// Mục thông báo tương ứng (để đếm chưa đọc dự phòng khi trang chat chưa báo). Trợ lý AI không có mục thông báo.
    pub fn category(self) -> Option<Category> {
        match self {
            ChatTab::Internal => Some(Category::Chat),
            ChatTab::Work => Some(Category::WorkChat),
            ChatTab::Assistant => None,
        }
    }

    pub fn of_category(category: Category) -> Option<ChatTab> {
        match category {
            Category::Chat => Some(ChatTab::Internal),
            Category::WorkChat => Some(ChatTab::Work),
            Category::Notification => None,
        }
    }
}

/// Một chỗ trong chat: tab, và (tuỳ chọn) đoạn chat nội bộ hoặc công việc cụ thể.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ChatTarget {
    pub tab: ChatTab,
    /// Id đoạn chat nội bộ (`conversation`).
    pub conversation: Option<String>,
    /// Id công việc/dự án của chat công việc (`work`).
    pub work: Option<String>,
}

impl ChatTarget {
    pub fn tab(tab: ChatTab) -> ChatTarget {
        ChatTarget { tab, conversation: None, work: None }
    }

    /// Id của đoạn chat (nội bộ hoặc công việc), nếu có.
    pub fn thread(&self) -> Option<&str> {
        match self.tab {
            ChatTab::Internal => self.conversation.as_deref(),
            ChatTab::Work => self.work.as_deref(),
            ChatTab::Assistant => None,
        }
    }
}

pub const MAX_THREAD_ID: usize = 128;

pub fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Id đoạn chat hợp lệ: 1..=128 ký tự `A-Z a-z 0-9 - _ . : ~ @` (sau khi giải mã `%xx`).
pub fn valid_thread_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_THREAD_ID && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:~@".contains(c))
}

fn thread_id(raw: &str) -> Option<String> {
    let decoded = percent_decode(raw)?;
    valid_thread_id(&decoded).then_some(decoded)
}

/// Đoạn chat mà đường dẫn của thông báo chỉ tới: `/dashboard#chat/<id>` (nội bộ), `/dashboard#chat/work/<entityId>` (công việc),
/// `/dashboard#chat` hoặc `/dashboard#chat/work` (chỉ tab). Hội thoại KHÁCH (ERP Connect) nằm ở tab con "Khách hàng" của tab Chat: `/dashboard#chat/khach[/<id>]`
/// và đường cũ `/customers[?conversation=<id>]` (web đã bỏ trang riêng, chỉ còn chuyển hướng) cũng mở tab Chat, đúng hội thoại (trang chat tự nhận ra mã là hội
/// thoại khách). Đường dẫn khác (chuông, trang phân hệ) thì `None`: mở web như cũ.
pub fn target_from_link(link: &str) -> Option<ChatTarget> {
    if let Some(target) = customer_target(link) {
        return Some(target);
    }
    let (path, fragment) = link.split_once('#')?;
    let path = path.split('?').next().unwrap_or(path).trim_end_matches('/');
    if path != "/dashboard" {
        return None;
    }
    let rest = fragment.strip_prefix("chat")?;
    let rest = rest.split(['?', '&']).next().unwrap_or("");
    let rest = rest.trim_end_matches('/');
    if rest.is_empty() {
        return Some(ChatTarget::tab(ChatTab::Internal));
    }
    let rest = rest.strip_prefix('/')?;
    if rest == "khach" {
        return Some(ChatTarget::tab(ChatTab::Internal));
    }
    if let Some(id) = rest.strip_prefix("khach/") {
        return Some(ChatTarget { tab: ChatTab::Internal, conversation: Some(thread_id(id)?), work: None });
    }
    if rest == "work" {
        return Some(ChatTarget::tab(ChatTab::Work));
    }
    if let Some(id) = rest.strip_prefix("work/") {
        return Some(ChatTarget { tab: ChatTab::Work, conversation: None, work: Some(thread_id(id)?) });
    }
    Some(ChatTarget { tab: ChatTab::Internal, conversation: Some(thread_id(rest)?), work: None })
}

/// Đường cũ của trang Khách hàng (`/customers`, `/customers/`, kèm `?conversation=<id>` hay tham số khác): tab Chat, đúng hội thoại khách nếu có mã hợp lệ.
fn customer_target(link: &str) -> Option<ChatTarget> {
    let (before_hash, _) = link.split_once('#').unwrap_or((link, ""));
    let (path, query) = before_hash.split_once('?').unwrap_or((before_hash, ""));
    if path.trim_end_matches('/') != "/customers" {
        return None;
    }
    let conversation = query.split('&').find_map(|pair| pair.strip_prefix("conversation=")).and_then(thread_id);
    Some(ChatTarget { tab: ChatTab::Internal, conversation, work: None })
}

fn encode_query(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Đường dẫn trang chat nhúng trong khung của trợ lý (`next` của web-session, mục 5b): luôn `embed=1` (trang ẩn thanh tab riêng).
pub fn chat_path(target: &ChatTarget) -> String {
    let mut path = format!("/desktop/chat?embed=1&tab={}", target.tab.as_str());
    if let Some(id) = &target.conversation {
        path.push_str("&conversation=");
        path.push_str(&encode_query(id));
    }
    if let Some(id) = &target.work {
        path.push_str("&work=");
        path.push_str(&encode_query(id));
    }
    path
}

/// App → trang: mở tab/đoạn chat (không tải lại trang).
pub fn open_message(target: &ChatTarget) -> String {
    let mut message = json!({ "type": "open", "tab": target.tab.as_str() });
    if let Some(id) = &target.conversation {
        message["conversation"] = json!(id);
    }
    if let Some(id) = &target.work {
        message["work"] = json!(id);
    }
    message.to_string()
}

/// App → trang: khung chat đang hiện hay không.
pub fn visibility_message(visible: bool) -> String {
    json!({ "type": "visibility", "visible": visible }).to_string()
}

/// Chuỗi kéo thả của một tài liệu Workspace (`ep-doc:<id dự án, có thể rỗng>:<id tài liệu>`, cùng dạng với `shared-ui/document-drag-payload.ts`).
/// Chỉ nhận đúng dạng này: trang là nơi không tin cậy, app không chuyển chữ lạ cho trang kia.
pub fn valid_doc_drag(text: &str) -> bool {
    if text.starts_with("ep-nas:") {
        return valid_nas_drag(text);
    }
    let Some(rest) = text.strip_prefix("ep-doc:") else { return false };
    let Some((project, document)) = rest.split_once(':') else { return false };
    let uuid = |part: &str| part.len() == 36 && part.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    uuid(document) && (project.is_empty() || uuid(project))
}

/// Chuỗi kéo thả của một TỆP trong Kho NAS: `ep-nas:<thư mục chia sẻ>:<đường dẫn>:<tên tệp>`, mỗi phần mã hoá phần trăm (`encodeURIComponent`) nên không chứa `:`.
/// Chỉ nhận đúng dạng này, giới hạn độ dài và không ký tự điều khiển sau khi giải mã; trang nhận tự lấy tệp bằng API của web theo quyền người dùng, app không
/// đưa nội dung tệp qua mình.
pub fn valid_nas_drag(text: &str) -> bool {
    const MAX: usize = 1500;
    let Some(rest) = text.strip_prefix("ep-nas:") else { return false };
    if text.len() > MAX {
        return false;
    }
    let parts: Vec<&str> = rest.split(':').collect();
    if parts.len() != 3 {
        return false;
    }
    let ok_char = |c: char| c.is_ascii_alphanumeric() || "-_.~!*'()%".contains(c);
    let mut decoded = Vec::with_capacity(3);
    for part in &parts {
        if part.is_empty() || !part.chars().all(ok_char) {
            return false;
        }
        match decode_percent(part) {
            Some(text) if !text.chars().any(|c| c.is_control()) => decoded.push(text),
            _ => return false,
        }
    }
    !decoded[1].split('/').any(|segment| segment == "..")
}

/// Giải mã phần trăm; `None` nếu có `%` không kèm đủ hai chữ số hex hoặc kết quả không phải UTF-8.
fn decode_percent(part: &str) -> Option<String> {
    let bytes = part.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = part.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// App → trang: trang bên kia đang kéo một tài liệu (`payload`) hoặc đã thôi (`None`). Trang nhận dùng nó để hiện chỉ báo "Thả để đính kèm"
/// và nhận tài liệu ngay cả khi WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView.
pub fn doc_drag_message(payload: Option<&str>) -> String {
    json!({ "type": "doc-drag", "payload": payload }).to_string()
}

/// Một trang từ xa của app có thể là NGUỒN hoặc ĐÍCH của lượt kéo tài liệu: trang chat của khung, trang chi tiết của một cửa sổ công việc riêng
/// (`Work(số hiệu cửa sổ)`), trang xử lý ở cửa sổ làm việc lớn (có thể là chính trang chi tiết công việc mở từ thông báo).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DragPeer {
    Chat,
    Work(u32),
    Case,
    /// Khu Tài liệu của khung (Explorer): nguồn kéo tệp Kho NAS.
    Docs,
    /// Khu Họp của khung (phòng họp nhúng, có chat trong họp): đích nhận tệp.
    Meet,
}

/// Trang nào nhận tin `doc-drag`: MỌI trang đang có (đã tạo, đang chạy) trừ trang nguồn (trang nguồn tự có dữ liệu kéo của chính nó).
/// `from = None` (app tự báo kết thúc vì khung/cửa sổ đóng giữa chừng): gửi cho tất cả. Giữ thứ tự của `peers`, bỏ trùng.
pub fn doc_drag_targets(from: Option<DragPeer>, peers: &[DragPeer]) -> Vec<DragPeer> {
    let mut targets: Vec<DragPeer> = Vec::with_capacity(peers.len());
    for peer in peers {
        if Some(*peer) != from && !targets.contains(peer) {
            targets.push(*peer);
        }
    }
    targets
}

/// Lượt kéo tài liệu đang diễn ra giữa các trang (chat, chi tiết công việc, trang xử lý). Trang nguồn báo `doc-drag` bắt
/// đầu/kết thúc; app chuyển tin cho mọi trang còn lại (`doc_drag_targets`), bỏ tin trùng, và báo kết thúc khi khung/cửa sổ nguồn bị ẩn giữa
/// chừng (không để chỉ báo "Thả để đính kèm" treo).
#[derive(Debug, Default)]
pub struct DocDrag {
    current: Option<String>,
    source: Option<DragPeer>,
}

impl DocDrag {
    /// Trang `from` báo trạng thái mới. Trả tin cần chuyển cho các trang đích, hoặc `None` khi không có gì đổi.
    pub fn update(&mut self, from: DragPeer, payload: Option<String>) -> Option<String> {
        if self.current == payload {
            return None;
        }
        self.source = payload.as_ref().map(|_| from);
        self.current = payload;
        Some(doc_drag_message(self.current.as_deref()))
    }

    /// Trang đang là nguồn của lượt kéo dở (nếu có).
    pub fn source(&self) -> Option<DragPeer> {
        self.source
    }

    pub fn active(&self) -> bool {
        self.current.is_some()
    }

    /// Khung ẩn/đổi trang: báo hết kéo nếu đang kéo dở (gửi cho mọi trang).
    pub fn clear(&mut self) -> Option<String> {
        if self.current.is_none() {
            return None;
        }
        self.current = None;
        self.source = None;
        Some(doc_drag_message(None))
    }

    /// Một cửa sổ/trang bị ẩn: chỉ báo hết kéo nếu chính nó đang là nguồn (lượt kéo của trang khác vẫn tiếp tục).
    pub fn clear_from(&mut self, peer: DragPeer) -> Option<String> {
        if self.source == Some(peer) {
            self.clear()
        } else {
            None
        }
    }
}

/// Địa chỉ rút gọn để ghi nhật ký: chỉ gốc + đường dẫn (tối đa 120 ký tự), BỎ truy vấn và `#` vì URL ký sẵn của kho tệp mang chữ ký
/// và mã phiên đổi một lần nằm trong truy vấn. Không phải http(s) thì chỉ ghi loại (`blob:`, `about:`...).
pub fn redact_url(url: &str) -> String {
    let url = url.trim();
    let bare = url.split(['?', '#']).next().unwrap_or("");
    let mut out = match origin_of(url) {
        Some(_) => bare.to_owned(),
        None => match url.split_once(':') {
            Some((scheme, _)) if !scheme.is_empty() && scheme.len() <= 16 && scheme.chars().all(|c| c.is_ascii_alphanumeric()) => format!("{scheme}:…"),
            _ => "(không rõ)".to_owned(),
        },
    };
    if out.chars().count() > 120 {
        out = out.chars().take(119).collect::<String>() + "…";
    }
    let tail = if url.contains('?') { " ?…" } else { "" };
    format!("{out}{tail}")
}

/// Che phần truy vấn của mọi địa chỉ http(s) trong một câu (tin nhật ký của trang): `https://kho/a.pdf?X-Amz-...` → `https://kho/a.pdf ?…`.
pub fn mask_queries(text: &str) -> String {
    text.split(' ')
        .map(|word| if word.starts_with("http://") || word.starts_with("https://") { redact_url(word) } else { word.to_owned() })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Mức của tin nhật ký trang gửi (`{type:'log', level, message}`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageLogLevel {
    Info,
    Warn,
}

/// Tin từ trang chat (`window.chrome.webview.postMessage(obj)`), đã kiểm dạng.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeMessage {
    /// Icon phân hệ của web (Brand Studio) cho thanh điều hướng, ĐÃ LỌC SẠCH (`crate::brand_icons::clean`): `{<vị trí>: {key, viewBox, rootAttrs, defs, children}}`.
    BrandIcons(Value),
    Unread { internal: u32, work: u32 },
    /// Số hội thoại khách (ERP Connect) có tin chưa đọc, cho huy hiệu khu "Khách hàng" (`{type:'customers-unread', count}`, do `ui/chat-inject.js` hỏi
    /// `/api/platform/v1/connect/unread`). Chỉ hiện ở thanh điều hướng, KHÔNG cộng vào huy hiệu biểu tượng nổi (chat nội bộ đã gồm tin khách của mình).
    CustomersUnread { count: u32 },
    Active { target: ChatTarget, visible: bool },
    OpenExternal(String),
    SessionExpired,
    Ready,
    /// Trang xử lý hồ sơ: đã xử lý xong bước (`action`: duyệt/từ chối/...).
    CaseDone { instance_id: String, action: Option<String> },
    /// Trang xử lý hồ sơ: người dùng bấm quay lại.
    Back,
    /// Trang chat: người dùng bấm "Xem chi tiết công việc" của công việc `work_item_id` → app mở (hoặc đưa lên) CỬA SỔ RIÊNG của công việc đó
    /// (`workwin`). `None` (tin `null` của bản trang cũ khi bỏ chọn) app bỏ qua: cửa sổ công việc đóng bằng chính nó. Với trang chi tiết công
    /// việc ở cửa sổ riêng, tin `back` (nút X của trang) là yêu cầu đóng cửa sổ.
    WorkDetail { work_item_id: Option<String> },
    /// Trang đang kéo (`Some`) hoặc thôi kéo (`None`) một tài liệu Workspace: app chuyển cho trang bên kia (xem `DocDrag`).
    DocDrag { payload: Option<String> },
    /// Trang chat báo tenant có phân hệ Trợ lý hay không (`{type:'assistant', available, name?}`): app hiện/ẩn tab Trợ lý AI. `name`: tên trợ lý do
    /// công ty đặt (mặc định "ERP AI"), hiện ở thanh điều hướng; trang cũ không gửi thì `None` (giữ nhãn "Trợ lý AI").
    Assistant { available: bool, name: Option<String> },
    /// Báo người này có phân hệ Tài liệu (Hồ sơ & Tài liệu, Kho NAS) hay không (`{type:'documents', available}`): app hiện/ẩn mục "Tài liệu". Do script app chèn vào
    /// trang chat (`ui/chat-inject.js`) gửi, KHÔNG phải trang web: nên không cần deploy web.
    Documents { available: bool },
    /// Họp bằng link dùng được hay không (`{type:'meetings', available}`, cũng do `ui/chat-inject.js` gửi): app hiện/ẩn mục "Họp" ở thanh điều hướng trái.
    Meetings { available: bool },
    /// Người này có Lịch biểu (quyền `core.calendar.*` hoặc quản trị) hay không (`{type:'calendar', available}`, do `ui/chat-inject.js` gửi): app hiện/ẩn khu "Lịch".
    Calendar { available: bool },
    /// Người này có phân hệ Nhân sự (đơn từ) hay không (`{type:'requests', available}`, do `ui/chat-inject.js` gửi): app hiện/ẩn khu "Đơn từ".
    Requests { available: bool },
    /// Người này có phân hệ Dự án & Công việc / Quy trình / Mạng nội bộ / Văn thư / Tài chính hay không (`{type:'projects'|'procedures'|'social'|'correspondence'|'crm'|'finance'|'inventory'|'maintenance'|'reports'|'mail'|'customers', available}`, do `ui/chat-inject.js` gửi):
    /// app hiện/ẩn khu tương ứng (`tab` luôn là một khu `Tab::is_module`).
    Module { tab: crate::panel::Tab, available: bool },
    /// Cuộc gọi trong trang chat: có cuộc gọi đến (app hiện khung chat lên), đang gọi, hay đã hết.
    Call { state: CallBridgeState, from: Option<String> },
    /// Trang ghi một dòng chẩn đoán vào nhật ký của app (xem trước tệp lỗi, kéo thả...): đã bỏ ký tự điều khiển, cắt 300 ký tự. Trang
    /// không được (và không có lý do) gửi URL ký hay dữ liệu nhạy cảm; app vẫn che phần truy vấn của mọi URL trong chữ.
    Log { level: PageLogLevel, message: String },
    /// Trang xin mở cuộc họp bằng link `/meet/<code>` trong CỬA SỔ HỌP RIÊNG của trợ lý (`{type:'meeting', code}`; mã đã chuẩn hoá, mục 5n).
    /// Mặc định trang chat vào họp ngay trong khung (chế độ `embedded`); tin này là lựa chọn "Mở cửa sổ riêng".
    Meeting { code: String },
    /// Trang chi tiết công việc ở cửa sổ riêng xin CHUYỂN TIẾP NGAY TRONG CHÍNH CỬA SỔ đó sang một trang phân hệ (ví dụ trang dự án) thay vì mở cửa sổ khác
    /// (`{type:'open-in-window', url:'<đường dẫn tương đối>'}`). `url` là dữ liệu của trang (KHÔNG tin cậy): app kiểm bằng `workwin::in_window_page` và
    /// dựng lại địa chỉ đầy đủ trên gốc ERP; sai thì bỏ + ghi nhật ký. Chỉ cửa sổ công việc/trang xử lý nhận; nơi khác bỏ + ghi nhật ký.
    OpenInWindow { url: String },
    /// Nút cắt ảnh ở ô soạn tin (`{type:'screenshot', id}`, chỉ khi app báo khả năng `screenshot`): app ẩn cửa sổ của trang, chụp màn hình và mở lớp cắt
    /// màn hình (mục 5o) thay cho hộp chọn màn hình của `getDisplayMedia`; kết quả gửi lại đúng trang bằng `{type:'screenshot-result', id, ...}`.
    Screenshot { id: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallBridgeState {
    Incoming,
    Active,
    Idle,
}

/// Khả năng của app báo cho MỌI trang từ xa (`window.__ASSISTANT_CAPS`, mảng chuỗi, mở rộng được): trang đọc cờ để biết app có hiểu tin mới không và
/// dùng đường dự phòng khi app cũ chưa có (ví dụ `open-in-window`, nếu thiếu thì trang gửi `open-external`).
pub const CAPABILITIES: &[&str] = &["open-in-window", "screenshot"];

/// Script khởi tạo đặt `window.__ASSISTANT_CAPS`: chỉ THÊM các khả năng còn thiếu vào mảng đã có (không ghi đè, không đổi hành vi nào khác).
pub fn capabilities_script() -> String {
    let list = CAPABILITIES.iter().map(|name| format!("'{name}'")).collect::<Vec<_>>().join(",");
    format!("(function(){{var c=window.__ASSISTANT_CAPS;if(!Array.isArray(c)){{c=[];window.__ASSISTANT_CAPS=c}}[{list}].forEach(function(n){{if(c.indexOf(n)<0)c.push(n)}})}})();")
}

/// Số chưa đọc vô lý (âm, lẻ, quá lớn) bị bỏ, để huy hiệu không hiện rác.
const MAX_UNREAD: u64 = 1_000_000;

/// Tên Trợ lý AI do công ty đặt (trang chat gửi, máy chủ đã kiểm): gộp khoảng trắng; rỗng, quá 30 ký tự, có ký tự điều khiển hoặc `<` `>` thì bỏ qua.
pub fn assistant_name(raw: &str) -> Option<String> {
    let clean = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = clean.chars().count();
    ((1..=30).contains(&count) && !clean.chars().any(|c| c.is_control() || c == '<' || c == '>')).then_some(clean)
}

/// Đọc tin của trang (chuỗi JSON). Sai dạng, quá dài, loại lạ thì `None` (bỏ qua, không panic).
pub fn parse_bridge(json_text: &str) -> Option<BridgeMessage> {
    // Tin icon phân hệ lớn hơn (tối đa `brand_icons::MAX_MESSAGE_BYTES`); mọi tin khác vẫn tối đa 8 KB.
    if json_text.len() > crate::brand_icons::MAX_MESSAGE_BYTES {
        return None;
    }
    let mut value: Value = serde_json::from_str(json_text).ok()?;
    // `postMessage("chuỗi JSON")` cũng được chấp nhận (trang cũ hoặc qua `window.ipc`).
    if let Value::String(inner) = &value {
        if inner.len() > crate::brand_icons::MAX_MESSAGE_BYTES {
            return None;
        }
        value = serde_json::from_str(inner).ok()?;
    }
    let object = value.as_object()?;
    if object.get("type").and_then(Value::as_str) == Some("brand-icons") {
        return crate::brand_icons::clean(object.get("icons")?).map(BridgeMessage::BrandIcons);
    }
    if json_text.len() > 8192 {
        return None;
    }
    let count = |key: &str| object.get(key).and_then(Value::as_u64).filter(|n| *n <= MAX_UNREAD).map(|n| n as u32);
    let id = |key: &str| match object.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(text)) if text.is_empty() => Some(None),
        Some(Value::String(text)) if valid_thread_id(text) => Some(Some(text.clone())),
        _ => None,
    };
    Some(match object.get("type")?.as_str()? {
        "unread" => BridgeMessage::Unread { internal: count("internal")?, work: count("work")? },
        "customers-unread" => BridgeMessage::CustomersUnread { count: count("count")? },
        "active" => {
            let tab = ChatTab::parse(object.get("tab")?.as_str()?)?;
            let (conversation, work) = (id("conversation")?, id("work")?);
            let target = match tab {
                ChatTab::Internal => ChatTarget { tab, conversation, work: None },
                ChatTab::Work => ChatTarget { tab, conversation: None, work },
                ChatTab::Assistant => ChatTarget::tab(ChatTab::Assistant),
            };
            BridgeMessage::Active { target, visible: object.get("visible").and_then(Value::as_bool).unwrap_or(false) }
        }
        "open-external" => {
            let url = object.get("url")?.as_str()?;
            (url.len() <= 2048).then_some(())?;
            BridgeMessage::OpenExternal(url.to_owned())
        }
        "session-expired" => BridgeMessage::SessionExpired,
        "ready" => BridgeMessage::Ready,
        "case-done" => BridgeMessage::CaseDone {
            instance_id: object.get("instanceId")?.as_str().filter(|id| valid_thread_id(id))?.to_owned(),
            action: object.get("action").and_then(Value::as_str).map(|a| a.chars().filter(|c| !c.is_control()).take(40).collect()),
        },
        "back" => BridgeMessage::Back,
        "assistant" => BridgeMessage::Assistant {
            available: object.get("available")?.as_bool()?,
            name: object.get("name").and_then(Value::as_str).and_then(assistant_name),
        },
        "documents" => BridgeMessage::Documents { available: object.get("available")?.as_bool()? },
        "meetings" => BridgeMessage::Meetings { available: object.get("available")?.as_bool()? },
        "calendar" => BridgeMessage::Calendar { available: object.get("available")?.as_bool()? },
        "requests" => BridgeMessage::Requests { available: object.get("available")?.as_bool()? },
        kind @ ("projects" | "procedures" | "social" | "correspondence" | "crm" | "finance" | "inventory" | "maintenance" | "reports" | "mail" | "customers") => {
            BridgeMessage::Module { tab: crate::panel::Tab::parse(kind)?, available: object.get("available")?.as_bool()? }
        }
        "work-detail" => BridgeMessage::WorkDetail {
            work_item_id: match object.get("workItemId") {
                None | Some(Value::Null) => None,
                Some(Value::String(text)) if text.is_empty() => None,
                Some(Value::String(text)) if valid_thread_id(text) => Some(text.clone()),
                _ => return None,
            },
        },
        "doc-drag" => BridgeMessage::DocDrag {
            payload: match object.get("payload") {
                None | Some(Value::Null) => None,
                Some(Value::String(text)) if text.is_empty() => None,
                Some(Value::String(text)) if valid_doc_drag(text) => Some(text.clone()),
                _ => return None,
            },
        },
        "call" => BridgeMessage::Call {
            state: match object.get("state")?.as_str()? {
                "incoming" => CallBridgeState::Incoming,
                "active" => CallBridgeState::Active,
                "idle" => CallBridgeState::Idle,
                _ => return None,
            },
            // Tên người gọi chỉ để hiện: bỏ ký tự điều khiển, cắt ngắn.
            from: object.get("from").and_then(Value::as_str).map(|name| name.chars().filter(|c| !c.is_control()).take(80).collect()),
        },
        "open-in-window" => {
            let url = object.get("url")?.as_str()?;
            (url.len() <= 2048).then_some(())?;
            BridgeMessage::OpenInWindow { url: url.to_owned() }
        }
        "screenshot" => BridgeMessage::Screenshot { id: object.get("id")?.as_str().filter(|id| crate::shot::valid_request_id(id))?.to_owned() },
        "meeting" => BridgeMessage::Meeting { code: crate::meeting::normalize(object.get("code")?.as_str()?)? },
        "log" => BridgeMessage::Log {
            level: match object.get("level").and_then(Value::as_str) {
                Some("warn") | Some("error") => PageLogLevel::Warn,
                _ => PageLogLevel::Info,
            },
            message: {
                let raw = object.get("message")?.as_str()?;
                let clean: String = raw.chars().filter(|c| !c.is_control()).take(300).collect();
                let clean = mask_queries(clean.trim());
                (!clean.is_empty()).then_some(clean)?
            },
        },
        _ => return None,
    })
}

/// Địa chỉ mở bằng trình duyệt mặc định cho `open-external`/cửa sổ mới/liên kết ra ngoài: url tuyệt đối http(s) (không có
/// thông tin đăng nhập, khoảng trắng, ký tự điều khiển) hoặc đường dẫn tương đối của ERP. Còn lại (`file:`, `javascript:`, `blob:`...)
/// thì `None`.
pub fn external_url(base: &str, url: &str) -> Option<String> {
    let url = url.trim();
    if url.starts_with('/') {
        return link_url(base, url);
    }
    let lower = url.to_ascii_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || url.len() > 2048 || url.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
        return None;
    }
    Some(url.to_owned())
}

/// Gốc (scheme + host + cổng) của một địa chỉ http(s), chữ thường.
pub fn origin_of(url: &str) -> Option<String> {
    let lower = url.trim().to_ascii_lowercase();
    let (scheme, rest) = lower.split_once("://")?;
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    (!authority.is_empty() && !authority.contains('@')).then(|| format!("{scheme}://{authority}"))
}

/// Trang xử lý bước quy trình nhúng trong khung (giai đoạn 2): `/modules/procedure/desktop/xu-ly/<instanceId>?embed=1`.
pub const CASE_PREFIX: &str = "/modules/procedure/desktop/xu-ly/";

/// Các trang web nhúng của khu Lịch, Đơn từ và Công văn (HỢP ĐỒNG đường dẫn với phía web, mỗi trang do một ứng dụng web phục vụ; đổi ở đây là đổi
/// ở MỘT chỗ). Cùng gốc ERP và cùng hồ sơ đăng nhập với khung chat, nạp thẳng không xin phiên riêng. Trang đọc `embed=1` để vẽ gọn (không thanh bên).
/// - Lịch: Lịch biểu của tôi (tuần/tháng; lịch điều xe, theo quyền người dùng; phòng họp nằm ở khu Họp).
pub const CALENDAR_PAGE: &str = "/desktop/lich?embed=1";
/// - Đơn từ: tạo đơn (nghỉ phép, tăng ca, giải trình công, công tác...) và xem đơn của tôi.
pub const REQUESTS_PAGE: &str = "/modules/hrm/desktop/don-tu?embed=1";
/// - Dự án, Quy trình, Mạng nội bộ: CẢ MỘT phân hệ của web mở nhúng (`desktop=1`: không thanh bên/chat nổi); `tabs=1` bật dải tab ngang để chuyển màn của phân hệ
///   (web `ModuleShellLight`), vì trang nhúng không có thanh bên. Quyền xem và ghi do máy chủ kiểm như trên web.
pub const PROJECTS_PAGE: &str = "/modules/workspace?desktop=1&tabs=1";
pub const PROCEDURES_PAGE: &str = "/modules/procedure?desktop=1&tabs=1";
pub const SOCIAL_PAGE: &str = "/modules/social?desktop=1&tabs=1";
/// - Nhân sự (khu `Tab::Requests`, khoá `requests` giữ nguyên để cài đặt đã lưu không hỏng): cả phân hệ Nhân sự & Công (Đơn từ, chấm công, nghỉ phép, duyệt đơn, hồ sơ...) theo quyền như web.
pub const HRM_PAGE: &str = "/modules/hrm?desktop=1&tabs=1";
/// - Văn thư: cả phân hệ Văn thư (công văn đến/đi, kho lưu trữ, báo cáo); khu Tài liệu không còn thẻ "Công văn" riêng.
pub const CORRESPONDENCE_PAGE: &str = "/modules/correspondence?desktop=1&tabs=1";
/// - Kinh doanh: cả phân hệ Khách hàng & Bán hàng (khách hàng, cơ hội, báo giá, hợp đồng, đơn bán, công nợ, bảo hành) theo quyền như web; khoá phân hệ trong danh mục là `crm`.
pub const CRM_PAGE: &str = "/modules/crm?desktop=1&tabs=1";
/// - Kho & Tài sản, Bảo trì: cả phân hệ theo quyền như web; khoá phân hệ trong danh mục là `inventory` / `maintenance`.
pub const INVENTORY_PAGE: &str = "/modules/inventory?desktop=1&tabs=1";
pub const MAINTENANCE_PAGE: &str = "/modules/maintenance?desktop=1&tabs=1";
/// - Báo cáo: ứng dụng lõi `/reports` (báo cáo tuỳ biến: thẻ số, bảng, biểu đồ; của tôi và được chia sẻ) theo quyền như web; không phải phân hệ nên không nằm trong danh mục phân hệ
///   (script chèn báo theo quyền `report.*` của `/api/auth/v1/me`, như Lịch). `tabs=1` chỉ để tên cửa sổ riêng nhận ra khu.
pub const REPORTS_PAGE: &str = "/reports?desktop=1&tabs=1";
/// - Thư: ứng dụng lõi `/mail` (hộp thư công ty, nhiều hộp thư) theo quyền `mail.*` như web; không phải phân hệ (script chèn báo theo quyền của `/api/auth/v1/me`, như Báo cáo).
pub const MAIL_PAGE: &str = "/mail?desktop=1&tabs=1";
/// Cửa sổ soạn thư mới (nút "Thư mới" ở khay và menu chuột phải khu Thư): trang Mail mở sẵn khung soạn, trong cửa sổ riêng.
pub const MAIL_COMPOSE_PATH: &str = "/mail?compose=new";
/// - Khách hàng (ĐÃ BỎ khỏi thanh điều hướng 24/12: web bỏ trang riêng `/customers`, khách nằm ở tab con "Khách hàng" của tab Chat; `ui/chat-inject.js` luôn báo
///   ẩn khu này). Giữ hằng số cho bản cài đã lưu thứ tự khu; trang cũ `/customers?desktop=1` nay web chuyển hướng về `/desktop/chat?segment=customers&khu=1`.
///   Mô tả cũ: ứng dụng lõi `/customers` (ERP Connect, hộp thư khách của nhân viên: Của tôi, Chờ nhận, Tất cả...) theo quyền như web; không phải phân hệ
///   (script chèn báo theo `/api/platform/v1/connect/capabilities`: công ty bật Connect và người dùng `canView || canChat`). Trang chỉ ẩn khung web nhờ dấu
///   `data-ep-desktop` của app; `desktop=1&tabs=1` như các khu khác (tên cửa sổ riêng nhận ra khu).
pub const CUSTOMERS_PAGE: &str = "/customers?desktop=1&tabs=1";
/// - Tài chính: cả phân hệ Tài chính (tổng quan, phiếu thu, phiếu chi, tài khoản, báo cáo) theo quyền như web; khoá phân hệ trong danh mục là `finance`.
pub const FINANCE_PAGE: &str = "/modules/finance?desktop=1&tabs=1";

/// Trang nhúng của khu phân hệ (`Tab::is_module`); khu khác `None`.
pub fn module_page(tab: crate::panel::Tab) -> Option<&'static str> {
    use crate::panel::Tab;
    match tab {
        Tab::Projects => Some(PROJECTS_PAGE),
        Tab::Procedures => Some(PROCEDURES_PAGE),
        Tab::Social => Some(SOCIAL_PAGE),
        Tab::Correspondence => Some(CORRESPONDENCE_PAGE),
        Tab::Crm => Some(CRM_PAGE),
        Tab::Finance => Some(FINANCE_PAGE),
        Tab::Inventory => Some(INVENTORY_PAGE),
        Tab::Maintenance => Some(MAINTENANCE_PAGE),
        Tab::Reports => Some(REPORTS_PAGE),
        Tab::Mail => Some(MAIL_PAGE),
        Tab::Customers => Some(CUSTOMERS_PAGE),
        Tab::Requests => Some(HRM_PAGE),
        _ => None,
    }
}

/// Khu phân hệ ứng với một đường dẫn trang nhúng (đúng một trong bốn trang trên, bỏ truy vấn/neo): dùng đặt tiêu đề cửa sổ riêng.
pub fn module_tab_of_page(path: &str) -> Option<crate::panel::Tab> {
    use crate::panel::Tab;
    let key = |page: &str| page.split(['?', '#']).next().unwrap_or(page).to_owned();
    let (before, _) = path.split_once('#').unwrap_or((path, ""));
    let (bare, query) = before.split_once('?').unwrap_or((before, ""));
    // Chỉ trang có `tabs=1` (trang của khu); trang cùng phân hệ mở từ thông báo (không có `tabs=1`) vẫn đặt tên theo loại thông báo.
    if !query.split('&').any(|part| part == "tabs=1") {
        return None;
    }
    let bare = bare.trim_end_matches('/');
    [Tab::Projects, Tab::Procedures, Tab::Social, Tab::Correspondence, Tab::Crm, Tab::Finance, Tab::Inventory, Tab::Maintenance, Tab::Reports, Tab::Mail, Tab::Customers, Tab::Requests].into_iter().find(|tab| module_page(*tab).is_some_and(|page| key(page) == bare))
}
/// - Công văn: xem và xử lý công văn đi/đến của Văn thư; trang mở từ thông báo; khu Tài liệu không còn thẻ này (đã có khu Văn thư).
pub const LETTERS_PAGE: &str = "/modules/correspondence/desktop/cong-van?embed=1";
/// - Tùy chọn nhận thông báo (theo phân hệ và loại; backend dùng chung toàn hệ thống): trang riêng mở trong CỬA SỔ RIÊNG từ nút "Tùy chọn" của khu
///   Thông báo và mục Cài đặt (lệnh giao diện `noticePrefs`), không có khu trong khung.
pub const NOTICE_PREFS_PAGE: &str = "/desktop/thong-bao?embed=1";
/// - Lịch sử hoạt động (nhật ký hoạt động của chính người dùng: đăng nhập, thiết bị, thao tác; docs/nhat-ky-hoat-dong.md): trang riêng mở trong
///   CỬA SỔ RIÊNG từ mục Cài đặt (lệnh giao diện `activity`), không có khu trong khung.
pub const ACTIVITY_PAGE: &str = "/desktop/lich-su-hoat-dong?embed=1";

/// Đường dẫn (không truy vấn, chữ thường) của các trang nhúng trên.
fn tool_page_bare(path: &str) -> Option<&'static str> {
    let bare = path.split(['?', '#']).next().unwrap_or(path).trim_end_matches('/').to_ascii_lowercase();
    [CALENDAR_PAGE, REQUESTS_PAGE, LETTERS_PAGE, NOTICE_PREFS_PAGE, ACTIVITY_PAGE]
        .into_iter()
        .map(|page| page.split('?').next().unwrap_or(page))
        .find(|page| bare == *page || bare.strip_prefix(page).is_some_and(|rest| rest.starts_with('/')))
}

/// Có phải trang nhúng của khu Lịch / Đơn từ / Công văn / Tùy chọn thông báo không (đúng đường dẫn, có thể kèm đường con và truy vấn).
pub fn is_tool_page(path: &str) -> bool {
    tool_page_bare(path).is_some()
}

/// Hồ sơ quy trình mà đường dẫn của thông báo (chuông) chỉ tới: `/procedures/instances/<id>` hoặc `/modules/procedure#workspace/<id>`.
/// Loại khác (giao việc, lịch, điều xe...) thì `None`: giữ mở trình duyệt.
pub fn case_from_link(link: &str) -> Option<String> {
    let raw = if let Some(rest) = link.strip_prefix("/procedures/instances/") {
        rest.split(['/', '?', '#']).next()?
    } else {
        let (path, fragment) = link.split_once('#')?;
        if path.split('?').next()?.trim_end_matches('/') != "/modules/procedure" {
            return None;
        }
        let rest = fragment.strip_prefix("workspace/")?;
        rest.split(['/', '?', '&']).next()?
    };
    thread_id(raw)
}

/// Trang xử lý hồ sơ nhúng trong khung (`next` của web-session).
pub fn case_path(instance_id: &str) -> String {
    format!("{CASE_PREFIX}{}?embed=1", encode_query(instance_id))
}

/// Trang của hồ sơ trên web (mở bằng trình duyệt khi trang xử lý trong khung lỗi).
pub fn case_web_link(instance_id: &str) -> String {
    format!("/modules/procedure#workspace/{}", encode_query(instance_id))
}

/// Trang chi tiết công việc nhúng ở khung bên trái của tab Chat công việc: `/modules/workspace/desktop/cong-viec/<workItemId>?embed=1`
/// (app Công việc của web). Đổi đường dẫn thật chỉ cần sửa hằng số này.
pub const DETAIL_PREFIX: &str = "/modules/workspace/desktop/cong-viec/";
/// Dạng ngắn mà web có thể dùng (`/desktop/cong-viec/<id>`): cũng được ở lại trong khung khi điều hướng.
const DETAIL_ALT_PREFIX: &str = "/desktop/cong-viec/";

/// Trang chi tiết công việc `work_item_id` (nhúng, `embed=1`).
pub fn detail_path(work_item_id: &str) -> String {
    format!("{DETAIL_PREFIX}{}?embed=1", encode_query(work_item_id))
}

/// Đường dẫn của trợ lý được phép làm `next` của web-session và được ở lại trong khung.
pub fn is_assistant_page(path: &str) -> bool {
    let bare = path.split(['?', '#']).next().unwrap_or(path).to_ascii_lowercase();
    bare == "/desktop/chat"
        || bare.starts_with("/desktop/chat/")
        || is_tool_page(&bare)
        || bare.starts_with(CASE_PREFIX)
        || bare.starts_with(&DETAIL_PREFIX.to_ascii_lowercase())
        || bare.starts_with(DETAIL_ALT_PREFIX)
}

/// Tệp/xem trước cùng gốc ERP (vé tải, `/files`, xem trước): mở trong app, không ra trình duyệt.
fn is_file_path(bare: &str) -> bool {
    bare.starts_with("/api/") || bare.starts_with("/files/") || bare == "/files" || bare.contains("/preview") || bare.contains("/download")
}

/// Có vẻ là tải tệp (đường `/download`, `?download=1`, `attachment`).
fn looks_like_download(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let (bare, query) = lower.split_once('?').unwrap_or((&lower, ""));
    bare.contains("/download") || query.split('&').any(|p| p == "download=1" || p == "download=true" || p.starts_with("disposition=attachment") || p == "attachment")
}

/// Tham số `name` (không phân biệt hoa/thường) của chuỗi truy vấn trong URL (không giải mã).
fn query_param<'a>(url: &'a str, name: &str) -> Option<&'a str> {
    let query = url.split_once('?')?.1.split('#').next().unwrap_or("");
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        key.eq_ignore_ascii_case(name).then_some(value)
    })
}

/// URL ký sẵn của kho tệp (S3/MinIO, thường KHÁC gốc ERP) do server cấp để xem/tải một tệp: có chữ ký AWS v4 trong truy vấn.
/// App không giữ tên miền kho (đổi theo môi trường), nên nhận diện theo chữ ký; chỉ dùng cho `http(s)` hợp lệ.
pub fn is_signed_file_url(url: &str) -> bool {
    origin_of(url).is_some()
        && external_url("", url).is_some()
        && query_param(url, "X-Amz-Signature").is_some_and(|value| !value.is_empty())
        && query_param(url, "X-Amz-Credential").is_some_and(|value| !value.is_empty())
}

/// URL ký buộc tải về (`response-content-disposition=attachment…`): kho trả `Content-Disposition: attachment`, tệp tải về chứ không thay trang.
fn is_signed_attachment(url: &str) -> bool {
    query_param(url, "response-content-disposition").is_some_and(|value| value.to_ascii_lowercase().starts_with("attachment"))
}

/// Việc khung chat làm với một lần điều hướng (khung chính).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Navigation {
    /// Cho trang tự điều hướng (trang chat/xử lý, đổi mã phiên, tải tệp cùng gốc: tệp tải về không thay trang).
    Allow,
    /// Xem tệp cùng gốc ERP (ảnh, PDF, xem trước) hoặc URL ký của kho: khung xem tệp ngay trong trang (`ui/file-viewer.js`) thay vì thay trang.
    Popup(String),
    /// Không điều hướng trong khung; mở bằng trình duyệt.
    External(String),
    /// Trang đăng nhập của web: phiên hết hạn → app xin phiên mới (5b) thay vì để người dùng gõ mật khẩu trong khung.
    SessionExpired,
    /// Link họp `/meet/<mã>` cùng gốc ERP: KHÔNG ra trình duyệt, KHÔNG thay trang chat; app mở cửa sổ họp riêng (mục 5n).
    Meeting(String),
    /// Chặn (tệp kéo thả không ai bắt, `javascript:`, `data:`...).
    Block,
}

fn path_of(url: &str) -> &str {
    let after_scheme = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    match after_scheme.find('/') {
        Some(index) => &after_scheme[index..],
        None => "/",
    }
}

/// Luật điều hướng của khung chat/xử lý. Ở lại trong khung: trang của trợ lý (`/desktop/chat…`, `/modules/procedure/desktop/xu-ly/…`),
/// đổi mã phiên, tải tệp cùng gốc. Xem tệp cùng gốc → cửa sổ xem trong app. Trang ERP khác, địa chỉ ngoài → trình duyệt.
pub fn navigation(base: &str, url: &str) -> Navigation {
    if url == "about:blank" {
        return Navigation::Allow;
    }
    let Some(origin) = origin_of(url) else {
        return Navigation::Block;
    };
    let same_origin = origin_of(base).is_some_and(|base| base == origin);
    if same_origin {
        let path = path_of(url);
        let bare = path.split(['?', '#']).next().unwrap_or(path).to_ascii_lowercase();
        if is_assistant_page(path) || bare == "/api/auth/v1/desktop/web-session/redeem" {
            return Navigation::Allow;
        }
        if let Some(code) = crate::meeting::code_from_path(path) {
            return Navigation::Meeting(code);
        }
        if bare == "/login" || bare.starts_with("/login/") || bare.starts_with("/auth/") || bare == "/sign-in" {
            return Navigation::SessionExpired;
        }
        if is_file_path(&bare) {
            return if looks_like_download(path) { Navigation::Allow } else { Navigation::Popup(url.to_owned()) };
        }
    }
    // URL ký của kho tệp (khác gốc ERP): tải về thì để WebView tải (hộp Lưu), xem thì cửa sổ xem trong app; không đẩy ra trình duyệt.
    if !same_origin && is_signed_file_url(url) {
        return if is_signed_attachment(url) { Navigation::Allow } else { Navigation::Popup(url.to_owned()) };
    }
    match external_url(base, url) {
        Some(url) => Navigation::External(url),
        None => Navigation::Block,
    }
}

/// Luật điều hướng của CỬA SỔ HỌP riêng: trang họp `/meet/<mã>` cùng gốc ở lại cửa sổ (kể cả đi sang cuộc họp khác: app giữ chỉ MỘT cuộc họp
/// nên trang tự quyết); đăng nhập hết phiên, tệp, trang ERP khác, địa chỉ ngoài: như `navigation` (không trang ERP nào khác nạp trong
/// cửa sổ họp, link họp ở đây không mở cửa sổ thứ hai).
pub fn meeting_navigation(base: &str, url: &str) -> Navigation {
    if let (Some(origin), Some(base_origin)) = (origin_of(url), origin_of(base)) {
        if origin == base_origin && crate::meeting::code_from_path(path_of(url)).is_some() {
            return Navigation::Allow;
        }
    }
    navigation(base, url)
}

/// Trang xin mở cửa sổ mới (`target=_blank`, `window.open`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NewWindow {
    /// Xem tệp trong app: ảnh, PDF, xem trước, `blob:` của trang. App KHÔNG để WebView2 tự mở cửa sổ bật lên (không qua xử lý tải, nằm dưới
    /// khung ghim) mà mở khung xem tệp ngay trong trang (`ui/file-viewer.js`).
    Popup,
    /// Tải tệp cùng gốc ngay trong trang (hộp Lưu của Windows).
    Download(String),
    /// Mở bằng trình duyệt mặc định.
    External(String),
    /// Link họp `/meet/<mã>` cùng gốc ERP: cửa sổ họp riêng của trợ lý (mục 5n), không trình duyệt.
    Meeting(String),
    Deny,
}

pub fn new_window(base: &str, url: &str) -> NewWindow {
    let lower = url.trim().to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("blob:") {
        // `blob:` chỉ của chính ERP (trang tự tạo để xem tệp).
        return if origin_of(rest).is_some() && origin_of(rest) == origin_of(base) { NewWindow::Popup } else { NewWindow::Deny };
    }
    let Some(origin) = origin_of(url) else {
        return NewWindow::Deny;
    };
    if origin_of(base).is_some_and(|b| b == origin) {
        let path = path_of(url);
        let bare = path.split(['?', '#']).next().unwrap_or(path).to_ascii_lowercase();
        if let Some(code) = crate::meeting::code_from_path(path) {
            return NewWindow::Meeting(code);
        }
        if is_file_path(&bare) {
            return if looks_like_download(path) { NewWindow::Download(url.to_owned()) } else { NewWindow::Popup };
        }
    }
    if origin_of(base).is_some_and(|b| b != origin) && is_signed_file_url(url) {
        return if is_signed_attachment(url) { NewWindow::Download(url.to_owned()) } else { NewWindow::Popup };
    }
    match external_url(base, url) {
        Some(url) => NewWindow::External(url),
        None => NewWindow::Deny,
    }
}

/// Có bỏ toast của tin chat này không: người dùng đang đọc đúng đoạn đó (khung chat đang hiện VÀ được chọn, trang báo `active`
/// trùng đoạn). Tin không chỉ tới đoạn cụ thể thì vẫn báo.
pub fn reading_now(active: Option<&ChatTarget>, page_visible: bool, panel_focused: bool, link: &str) -> bool {
    if !(page_visible && panel_focused) {
        return false;
    }
    let (Some(active), Some(target)) = (active, target_from_link(link)) else {
        return false;
    };
    target.thread().is_some() && active.tab == target.tab && active.thread() == target.thread()
}

/// Người dùng đang đọc đúng hội thoại KHÁCH (ERP Connect) của tin này ở khu "Khách hàng" (trang `/customers` nhúng báo `active` với `conversation` là
/// mã hội thoại khách; khu đang hiện và khung được chọn). Tin khách tới trợ lý là thông báo loại chat với liên kết `/dashboard#chat/<mã hội thoại>`
/// (realtime-api `draftsFromConnect`), cùng dạng với chat nội bộ, nên so như `reading_now` với tab Chat nội bộ.
pub fn reading_customer(active: Option<&str>, page_visible: bool, focused: bool, link: &str) -> bool {
    let Some(id) = active.filter(|id| valid_thread_id(id)) else { return false };
    reading_now(Some(&ChatTarget { tab: ChatTab::Internal, conversation: Some(id.to_owned()), work: None }), page_visible, focused, link)
}

/// Trang của khu Khách hàng, mở lại ĐÚNG hội thoại đang xem (nạp lại sau khi đăng nhập lại): `CUSTOMERS_PAGE` thêm `&conversation=<mã>`; mã không hợp
/// lệ hoặc không có thì trang khu như thường.
pub fn customers_page(conversation: Option<&str>) -> String {
    match conversation.filter(|id| valid_thread_id(id)) {
        Some(id) => format!("{CUSTOMERS_PAGE}&conversation={}", encode_query(id)),
        None => CUSTOMERS_PAGE.to_owned(),
    }
}

/// Chữ của huy hiệu: 0 → không hiện, quá 99 → `99+`.
pub fn badge_text(count: u64) -> Option<String> {
    match count {
        0 => None,
        1..=99 => Some(count.to_string()),
        _ => Some("99+".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: &str = "11111111-1111-4111-8111-111111111111";
    const D: &str = "22222222-2222-4222-8222-222222222222";

    #[test]
    fn chuoi_keo_tep_kho_nas_chi_nhan_dung_dang() {
        let ok = |s: &str| valid_doc_drag(s) && valid_nas_drag(s);
        assert!(ok("ep-nas:SAVINA:H%E1%BB%92%20S%C6%A0%2FB%C3%A1o%20c%C3%A1o.pdf:B%C3%A1o%20c%C3%A1o.pdf"));
        assert!(ok("ep-nas:KD:a.pdf:a.pdf"));
        for bad in [
            "ep-nas:",
            "ep-nas:SAVINA:a.pdf",                 // thiếu phần
            "ep-nas:SAVINA:a.pdf:b.pdf:c",         // thừa phần
            "ep-nas::a.pdf:a.pdf",                 // thư mục chia sẻ rỗng
            "ep-nas:S:%2E%2E%2Fx:x",               // vượt thư mục cha
            "ep-nas:S:a%2F..%2Fb:b",
            "ep-nas:S:a%0Ab:b",                    // ký tự điều khiển
            "ep-nas:S:a%zz:b",                     // mã hoá hỏng
            "ep-nas:S:a%:b",
            "ep-nas:S:a b:b",                      // chữ lạ không mã hoá
            "ep-nas:S:a<script>:b",
        ] {
            assert!(!valid_doc_drag(bad), "{bad}");
        }
        let long = format!("ep-nas:S:{}:x", "a".repeat(1500));
        assert!(!valid_nas_drag(&long), "quá dài");
        // Dạng cũ của tài liệu Workspace vẫn nhận như trước.
        assert!(valid_doc_drag("ep-doc::11111111-1111-4111-8111-111111111111"));
    }

    #[test]
    fn chuoi_keo_tha_tai_lieu_chi_nhan_dung_dang() {
        assert!(valid_doc_drag(&format!("ep-doc:{P}:{D}")));
        assert!(valid_doc_drag(&format!("ep-doc::{D}")), "kho dùng chung: id dự án rỗng");
        for bad in ["", "xin chao", "ep-doc:", "ep-doc:x:y", &format!("ep-doc:{P}"), &format!("ep-doc:{P}:{D}:thua"), &format!("http://x/ep-doc:{P}:{D}"), &format!("ep-doc:{P}:{}", "z".repeat(36))] {
            assert!(!valid_doc_drag(bad), "{bad}");
        }
    }

    #[test]
    fn tin_doc_drag_tu_trang_duoc_kiem_dang() {
        let payload = format!("ep-doc:{P}:{D}");
        let ok = format!(r#"{{"type":"doc-drag","payload":"{payload}"}}"#);
        assert_eq!(parse_bridge(&ok), Some(BridgeMessage::DocDrag { payload: Some(payload) }));
        for none in [r#"{"type":"doc-drag","payload":null}"#, r#"{"type":"doc-drag"}"#, r#"{"type":"doc-drag","payload":""}"#] {
            assert_eq!(parse_bridge(none), Some(BridgeMessage::DocDrag { payload: None }), "{none}");
        }
        // Chuỗi lạ hoặc sai kiểu: bỏ cả tin (không chuyển rác sang trang kia).
        for bad in [r#"{"type":"doc-drag","payload":"javascript:alert(1)"}"#, r#"{"type":"doc-drag","payload":5}"#] {
            assert_eq!(parse_bridge(bad), None, "{bad}");
        }
    }

    #[test]
    fn app_chuyen_tin_keo_tha_va_bo_tin_trung() {
        let mut drag = DocDrag::default();
        assert_eq!(drag.update(DragPeer::Work(1), None), None, "chưa kéo gì thì không có gì để báo");
        let payload = format!("ep-doc:{P}:{D}");
        let started = drag.update(DragPeer::Work(1), Some(payload.clone())).expect("bắt đầu kéo");
        let v: Value = serde_json::from_str(&started).unwrap();
        assert_eq!(v, json!({"type": "doc-drag", "payload": payload}));
        assert_eq!(drag.source(), Some(DragPeer::Work(1)));
        assert_eq!(drag.update(DragPeer::Work(1), Some(payload.clone())), None, "tin trùng bị bỏ");
        let ended: Value = serde_json::from_str(&drag.update(DragPeer::Work(1), None).expect("hết kéo")).unwrap();
        assert_eq!(ended, json!({"type": "doc-drag", "payload": null}));
        assert_eq!(drag.source(), None);
        // Khung ẩn giữa chừng: báo hết kéo đúng một lần.
        drag.update(DragPeer::Chat, Some(payload));
        assert!(drag.active());
        assert!(drag.clear().is_some());
        assert!(drag.clear().is_none());
    }

    #[test]
    fn cua_so_khac_dong_giua_luot_keo_chi_bao_het_khi_no_la_nguon() {
        let payload = format!("ep-doc:{P}:{D}");
        let mut drag = DocDrag::default();
        drag.update(DragPeer::Case, Some(payload.clone()));
        assert_eq!(drag.clear_from(DragPeer::Work(1)), None, "cửa sổ khác đóng: lượt kéo vẫn tiếp tục");
        assert!(drag.active());
        let ended: Value = serde_json::from_str(&drag.clear_from(DragPeer::Case).expect("nguồn đóng")).unwrap();
        assert_eq!(ended["payload"], Value::Null);
        assert!(!drag.active());
    }

    #[test]
    fn tin_keo_tha_chuyen_cho_moi_trang_tru_nguon() {
        let all = [DragPeer::Chat, DragPeer::Work(1), DragPeer::Work(2), DragPeer::Case];
        // Chi tiết công việc (cửa sổ riêng) → chat của khung + trang xử lý + cửa sổ công việc khác.
        assert_eq!(doc_drag_targets(Some(DragPeer::Work(1)), &all), vec![DragPeer::Chat, DragPeer::Work(2), DragPeer::Case]);
        // Trang công việc mở ở cửa sổ làm việc lớn (trang xử lý) → chat của khung.
        assert_eq!(doc_drag_targets(Some(DragPeer::Case), &[DragPeer::Case, DragPeer::Chat]), vec![DragPeer::Chat]);
        // Chat của khung → mọi cửa sổ chi tiết.
        assert_eq!(doc_drag_targets(Some(DragPeer::Chat), &all), vec![DragPeer::Work(1), DragPeer::Work(2), DragPeer::Case]);
        // App tự báo kết thúc: gửi cho tất cả, bỏ trùng.
        assert_eq!(doc_drag_targets(None, &[DragPeer::Chat, DragPeer::Chat, DragPeer::Work(1)]), vec![DragPeer::Chat, DragPeer::Work(1)]);
        assert!(doc_drag_targets(Some(DragPeer::Chat), &[DragPeer::Chat]).is_empty(), "không có trang nhận");
    }

    #[test]
    fn nhat_ky_khong_lo_chu_ky_cua_url() {
        assert_eq!(redact_url(SIGNED), "https://minio-erp.savinatestinghub.com/erp-documents/a/bao-cao.pdf ?…");
        assert_eq!(redact_url("https://erp.svndts.com/api/auth/v1/desktop/web-session/redeem?code=bimat"), "https://erp.svndts.com/api/auth/v1/desktop/web-session/redeem ?…");
        assert_eq!(redact_url("blob:https://erp.svndts.com/8c1d"), "blob:…");
        assert_eq!(redact_url("about:blank"), "about:…");
        assert_eq!(redact_url("javascript alert"), "(không rõ)");
        assert!(redact_url(&format!("https://a.vn/{}", "x".repeat(300))).chars().count() <= 121);
        assert_eq!(
            mask_queries(&format!("Xem trước lỗi: {SIGNED} (HTTP 403)")),
            "Xem trước lỗi: https://minio-erp.savinatestinghub.com/erp-documents/a/bao-cao.pdf ?… (HTTP 403)"
        );
    }

    #[test]
    fn tin_cat_man_hinh_tu_trang_chat() {
        assert_eq!(parse_bridge(r#"{"type":"screenshot","id":"shot-1"}"#), Some(BridgeMessage::Screenshot { id: "shot-1".into() }));
        assert_eq!(parse_bridge(r#"{"type":"screenshot"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"screenshot","id":"<script>"}"#), None);
        assert!(capabilities_script().contains("'screenshot'"), "trang biết app chụp được màn hình");
    }

    #[test]
    fn tin_nhat_ky_tu_trang() {
        assert_eq!(
            parse_bridge(r#"{"type":"log","level":"warn","message":"Xem trước PDF lỗi\n: Failed to fetch"}"#),
            Some(BridgeMessage::Log { level: PageLogLevel::Warn, message: "Xem trước PDF lỗi: Failed to fetch".into() })
        );
        assert_eq!(parse_bridge(r#"{"type":"log","message":"ok"}"#), Some(BridgeMessage::Log { level: PageLogLevel::Info, message: "ok".into() }));
        let long = format!(r#"{{"type":"log","message":"{}"}}"#, "x".repeat(900));
        assert!(matches!(parse_bridge(&long), Some(BridgeMessage::Log { message, .. }) if message.chars().count() == 300));
        for bad in [r#"{"type":"log"}"#, r#"{"type":"log","message":"   "}"#, r#"{"type":"log","message":5}"#] {
            assert_eq!(parse_bridge(bad), None, "{bad}");
        }
    }

    const BASE: &str = "https://erp.svndts.com";

    fn internal(id: &str) -> ChatTarget {
        ChatTarget { tab: ChatTab::Internal, conversation: Some(id.into()), work: None }
    }

    fn work(id: &str) -> ChatTarget {
        ChatTarget { tab: ChatTab::Work, conversation: None, work: Some(id.into()) }
    }

    #[test]
    fn nhan_dien_doan_chat_tu_duong_dan_thong_bao() {
        assert_eq!(target_from_link("/dashboard#chat/c-123"), Some(internal("c-123")));
        assert_eq!(target_from_link("/dashboard#chat/work/item-1"), Some(work("item-1")));
        assert_eq!(target_from_link("/dashboard#chat/work/PR%3A2024-001"), Some(work("PR:2024-001")));
        assert_eq!(target_from_link("/dashboard#chat"), Some(ChatTarget::tab(ChatTab::Internal)));
        assert_eq!(target_from_link("/dashboard#chat/work"), Some(ChatTarget::tab(ChatTab::Work)));
        assert_eq!(target_from_link("/dashboard/#chat/abc/"), Some(internal("abc")));
    }

    #[test]
    fn duong_dan_khong_phai_chat_hoac_sai_dang_thi_none() {
        for link in [
            "/modules/procedure#workspace/PR-1",
            "/dashboard",
            "/dashboard#notifications",
            "/dashboard#chatx/1",
            "/other#chat/1",
            "/dashboard#chat/a b",
            "/dashboard#chat/%zz",
            "/dashboard#chat/<script>",
            "/dashboard#chat/work/a%2Fb",
        ] {
            assert_eq!(target_from_link(link), None, "{link:?}");
        }
        assert_eq!(target_from_link("/dashboard#chat/work/"), Some(ChatTarget::tab(ChatTab::Work)));
        assert_eq!(target_from_link(&format!("/dashboard#chat/{}", "a".repeat(200))), None);
    }

    #[test]
    fn duong_dan_trang_chat_nhung_va_tin_open() {
        assert_eq!(chat_path(&ChatTarget::tab(ChatTab::Internal)), "/desktop/chat?embed=1&tab=internal");
        assert_eq!(chat_path(&work("PR:1")), "/desktop/chat?embed=1&tab=work&work=PR%3A1");
        assert_eq!(chat_path(&internal("c-1")), "/desktop/chat?embed=1&tab=internal&conversation=c-1");
        let message: Value = serde_json::from_str(&open_message(&work("w1"))).unwrap();
        assert_eq!(message, json!({"type":"open","tab":"work","work":"w1"}));
        let message: Value = serde_json::from_str(&open_message(&ChatTarget::tab(ChatTab::Internal))).unwrap();
        assert_eq!(message, json!({"type":"open","tab":"internal"}));
        assert_eq!(visibility_message(true), r#"{"type":"visibility","visible":true}"#);
    }

    #[test]
    fn doc_tin_cau_noi_hop_le() {
        assert_eq!(parse_bridge(r#"{"type":"unread","internal":3,"work":0}"#), Some(BridgeMessage::Unread { internal: 3, work: 0 }));
        assert_eq!(
            parse_bridge(r#"{"type":"active","tab":"internal","conversation":"c-1","visible":true}"#),
            Some(BridgeMessage::Active { target: internal("c-1"), visible: true })
        );
        assert_eq!(
            parse_bridge(r#"{"type":"active","tab":"work","work":"w-9","conversation":"bo-qua","visible":false}"#),
            Some(BridgeMessage::Active { target: work("w-9"), visible: false })
        );
        assert_eq!(
            parse_bridge(r#"{"type":"active","tab":"work","visible":true}"#),
            Some(BridgeMessage::Active { target: ChatTarget::tab(ChatTab::Work), visible: true })
        );
        assert_eq!(parse_bridge(r#"{"type":"open-external","url":"/workspace#x"}"#), Some(BridgeMessage::OpenExternal("/workspace#x".into())));
        assert_eq!(parse_bridge(r#"{"type":"session-expired"}"#), Some(BridgeMessage::SessionExpired));
        assert_eq!(parse_bridge(r#"{"type":"ready"}"#), Some(BridgeMessage::Ready));
        // Gửi dạng chuỗi JSON cũng được.
        assert_eq!(parse_bridge(r#""{\"type\":\"ready\"}""#), Some(BridgeMessage::Ready));
    }

    #[test]
    fn tin_cau_noi_sai_dang_bi_bo_qua() {
        for bad in [
            "", "null", "[]", "5", r#"{"type":"khac"}"#, r#"{"type":"unread","internal":-1,"work":0}"#,
            r#"{"type":"unread","internal":1.5,"work":0}"#, r#"{"type":"unread","internal":1}"#,
            r#"{"type":"unread","internal":99999999,"work":0}"#, r#"{"type":"active","tab":"x"}"#,
            r#"{"type":"active","tab":"internal","conversation":"a b"}"#, r#"{"type":"active","tab":"internal","conversation":5}"#,
            r#"{"type":"open-external"}"#, r#"{"type":5}"#,
        ] {
            assert_eq!(parse_bridge(bad), None, "{bad:?}");
        }
        assert_eq!(parse_bridge(&format!(r#"{{"type":"open-external","url":"/{}"}}"#, "a".repeat(9000))), None);
    }

    #[test]
    fn nhan_dien_ho_so_quy_trinh_tu_thong_bao() {
        assert_eq!(case_from_link("/procedures/instances/PI-2026-001").as_deref(), Some("PI-2026-001"));
        assert_eq!(case_from_link("/procedures/instances/abc/steps/2?x=1").as_deref(), Some("abc"));
        assert_eq!(case_from_link("/modules/procedure#workspace/PR-20261203-A099E3").as_deref(), Some("PR-20261203-A099E3"));
        assert_eq!(case_from_link("/modules/procedure#workspace/PR%3A1").as_deref(), Some("PR:1"));
        for other in [
            "/modules/procedure#workspace", "/modules/procedure", "/modules/procedure#reports/1", "/procedures/instances/",
            "/dashboard#chat/1", "/workspace#task/1", "/modules/fleet#trip/1", "/procedures/instances/a b", "/modules/procedurex#workspace/1",
        ] {
            assert_eq!(case_from_link(other), None, "{other:?}");
        }
        assert_eq!(case_path("PR:1"), "/modules/procedure/desktop/xu-ly/PR%3A1?embed=1");
        assert_eq!(case_web_link("PI-1"), "/modules/procedure#workspace/PI-1");
        assert!(is_assistant_page(&case_path("PI-1")));
        assert_eq!(
            parse_bridge(r#"{"type":"case-done","instanceId":"PI-1","action":"approve"}"#),
            Some(BridgeMessage::CaseDone { instance_id: "PI-1".into(), action: Some("approve".into()) })
        );
        assert_eq!(parse_bridge(r#"{"type":"case-done","instanceId":"a b"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"back"}"#), Some(BridgeMessage::Back));
    }

    #[test]
    fn chi_tiet_cong_viec_cau_noi_va_duong_dan() {
        assert_eq!(
            parse_bridge(r#"{"type":"work-detail","workItemId":"WI-1"}"#),
            Some(BridgeMessage::WorkDetail { work_item_id: Some("WI-1".into()) })
        );
        for none in [r#"{"type":"work-detail","workItemId":null}"#, r#"{"type":"work-detail"}"#, r#"{"type":"work-detail","workItemId":""}"#] {
            assert_eq!(parse_bridge(none), Some(BridgeMessage::WorkDetail { work_item_id: None }), "{none}");
        }
        // Cuộc gọi: ba trạng thái hợp lệ; tên người gọi bỏ ký tự điều khiển và cắt ngắn; trạng thái lạ bị bỏ.
        assert_eq!(
            parse_bridge(r#"{"type":"call","state":"incoming","from":"Nguyễn\nAn"}"#),
            Some(BridgeMessage::Call { state: CallBridgeState::Incoming, from: Some("NguyễnAn".into()) })
        );
        assert_eq!(parse_bridge(r#"{"type":"call","state":"active"}"#), Some(BridgeMessage::Call { state: CallBridgeState::Active, from: None }));
        assert_eq!(parse_bridge(r#"{"type":"call","state":"idle"}"#), Some(BridgeMessage::Call { state: CallBridgeState::Idle, from: None }));
        for bad in [r#"{"type":"call"}"#, r#"{"type":"call","state":"ringing"}"#, r#"{"type":"call","state":5}"#] {
            assert_eq!(parse_bridge(bad), None, "{bad}");
        }
        let long = format!(r#"{{"type":"call","state":"incoming","from":"{}"}}"#, "x".repeat(500));
        assert!(matches!(parse_bridge(&long), Some(BridgeMessage::Call { from: Some(name), .. }) if name.chars().count() == 80));
        for bad in [r#"{"type":"work-detail","workItemId":"a b"}"#, r#"{"type":"work-detail","workItemId":5}"#, r#"{"type":"work-detail","workItemId":"../x"}"#] {
            assert_eq!(parse_bridge(bad), None, "{bad}");
        }
        assert_eq!(detail_path("WI:1"), "/modules/workspace/desktop/cong-viec/WI%3A1?embed=1");
        assert!(is_assistant_page(&detail_path("WI-1")) && is_assistant_page("/desktop/cong-viec/WI-1?embed=1"));
        assert!(!is_assistant_page("/modules/workspace") && !is_assistant_page("/modules/workspace/desktop/khac"));
        // Điều hướng trong khung chi tiết: ở lại; trang ERP khác ra trình duyệt.
        assert_eq!(navigation(BASE, "https://erp.svndts.com/modules/workspace/desktop/cong-viec/WI-1?embed=1"), Navigation::Allow);
        assert_eq!(
            navigation(BASE, "https://erp.svndts.com/modules/workspace#project/P-1"),
            Navigation::External("https://erp.svndts.com/modules/workspace#project/P-1".into())
        );
    }

    #[test]
    fn mo_ngoai_chi_http_https_hoac_duong_dan_erp() {
        assert_eq!(external_url(BASE, "/workspace#PR-1"), Some(format!("{BASE}/workspace#PR-1")));
        assert_eq!(external_url(BASE, "https://example.com/a?b=1"), Some("https://example.com/a?b=1".into()));
        assert_eq!(external_url(BASE, "http://example.com"), Some("http://example.com".into()));
        for bad in [
            "javascript:alert(1)", "file:///C:/Windows/system32/calc.exe", "blob:https://erp.svndts.com/x", "data:text/html,x",
            "//evil.test", "https://", "https://user:pass@evil.test/", "https://a b", "ms-settings:", "\\\\server\\share", "relative/x",
        ] {
            assert_eq!(external_url(BASE, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn luat_dieu_huong_khung_chat() {
        assert_eq!(navigation(BASE, "https://erp.svndts.com/desktop/chat?embed=1&tab=internal"), Navigation::Allow);
        assert_eq!(navigation(BASE, "https://ERP.svndts.com/api/auth/v1/desktop/web-session/redeem?code=x"), Navigation::Allow);
        assert_eq!(navigation(BASE, "https://erp.svndts.com/desktop/chat?expired=1"), Navigation::Allow);
        assert_eq!(navigation(BASE, "about:blank"), Navigation::Allow);
        assert_eq!(navigation(BASE, "https://erp.svndts.com/login?next=%2Fdesktop%2Fchat"), Navigation::SessionExpired);
        assert_eq!(navigation(BASE, "https://erp.svndts.com/workspace#PR-1"), Navigation::External("https://erp.svndts.com/workspace#PR-1".into()));
        assert_eq!(navigation(BASE, "https://example.com/x"), Navigation::External("https://example.com/x".into()));
        // Trang khác gốc giả dạng đường dẫn chat: vẫn ra trình duyệt.
        assert_eq!(navigation(BASE, "https://evil.test/desktop/chat"), Navigation::External("https://evil.test/desktop/chat".into()));
        for bad in ["file:///C:/Users/a/Desktop/x.pdf", "javascript:alert(1)", "data:text/html,x", "blob:https://erp.svndts.com/1"] {
            assert_eq!(navigation(BASE, bad), Navigation::Block, "{bad:?}");
        }
    }

    #[test]
    fn xem_truoc_va_tai_tep_trong_app_trang_khac_ra_trinh_duyet() {
        assert_eq!(navigation(BASE, "https://erp.svndts.com/modules/procedure/desktop/xu-ly/PI-1?embed=1"), Navigation::Allow);
        assert_eq!(navigation(BASE, "https://erp.svndts.com/api/files/v1/tickets/abc/download"), Navigation::Allow, "tải: ở lại trang");
        assert_eq!(navigation(BASE, "https://erp.svndts.com/api/files/v1/f-1?download=1"), Navigation::Allow);
        assert_eq!(
            navigation(BASE, "https://erp.svndts.com/api/files/v1/f-1/preview"),
            Navigation::Popup("https://erp.svndts.com/api/files/v1/f-1/preview".into()),
            "xem PDF/ảnh: cửa sổ xem trong app, không thay trang chat"
        );
        assert_eq!(navigation(BASE, "https://erp.svndts.com/modules/procedure#workspace/PR-1"), Navigation::External("https://erp.svndts.com/modules/procedure#workspace/PR-1".into()));
        assert_eq!(new_window(BASE, "https://erp.svndts.com/api/files/v1/f-1/preview"), NewWindow::Popup);
        assert_eq!(new_window(BASE, "https://erp.svndts.com/files/abc.pdf"), NewWindow::Popup);
        assert_eq!(new_window(BASE, "blob:https://erp.svndts.com/8c1d-uuid"), NewWindow::Popup);
        assert_eq!(new_window(BASE, "blob:https://evil.test/8c1d"), NewWindow::Deny);
        assert_eq!(
            new_window(BASE, "https://erp.svndts.com/api/files/v1/f-1/download"),
            NewWindow::Download("https://erp.svndts.com/api/files/v1/f-1/download".into())
        );
        assert_eq!(new_window(BASE, "https://erp.svndts.com/dashboard"), NewWindow::External("https://erp.svndts.com/dashboard".into()));
        assert_eq!(new_window(BASE, "https://example.com/a.pdf"), NewWindow::External("https://example.com/a.pdf".into()), "tệp ngoài ERP: trình duyệt");
        assert_eq!(new_window(BASE, "javascript:alert(1)"), NewWindow::Deny);
        assert_eq!(new_window(BASE, "file:///C:/x.pdf"), NewWindow::Deny);
        assert!(is_assistant_page("/desktop/chat?embed=1") && is_assistant_page("/modules/procedure/desktop/xu-ly/PI-1?embed=1"));
        assert!(!is_assistant_page("/modules/procedure") && !is_assistant_page("/desktop/chatx"));
    }

    #[test]
    fn chi_bo_toast_khi_dang_doc_dung_doan_va_khung_dang_chon() {
        let active = internal("c-1");
        assert!(reading_now(Some(&active), true, true, "/dashboard#chat/c-1"));
        assert!(!reading_now(Some(&active), true, false, "/dashboard#chat/c-1"), "khung không được chọn");
        assert!(!reading_now(Some(&active), false, true, "/dashboard#chat/c-1"), "trang báo đang ẩn");
        assert!(!reading_now(Some(&active), true, true, "/dashboard#chat/c-2"), "đoạn khác");
        assert!(!reading_now(Some(&active), true, true, "/dashboard#chat/work/c-1"), "tab khác");
        assert!(!reading_now(None, true, true, "/dashboard#chat/c-1"));
        assert!(!reading_now(Some(&ChatTarget::tab(ChatTab::Internal)), true, true, "/dashboard#chat"), "không có đoạn cụ thể");
        assert!(reading_now(Some(&work("w")), true, true, "/dashboard#chat/work/w"));
    }

    #[test]
    fn hoi_thoai_khach_dang_mo_cung_khong_bao_trung_va_mo_lai_dung_cho() {
        // Trang chat (tab Khách hàng của khung chat) báo `active` với mã hội thoại KHÁCH: cùng đường với chat nội bộ, không phân biệt.
        let message = format!(r#"{{"type":"active","tab":"internal","conversation":"{P}","visible":true}}"#);
        let Some(BridgeMessage::Active { target, visible: true }) = parse_bridge(&message) else { panic!("phải nhận tin active") };
        assert_eq!(target, internal(P));
        // Tin khách tới trợ lý (`draftsFromConnect`): `/dashboard#chat/<mã hội thoại khách>` → không toast khi đang đọc đúng hội thoại đó.
        let link = format!("/dashboard#chat/{P}");
        assert!(reading_now(Some(&target), true, true, &link));
        assert!(!reading_now(Some(&target), true, true, &format!("/dashboard#chat/{D}")), "khách khác vẫn báo");
        // Hết phiên / tải lại trang chat: xin phiên với `next` mở lại đúng hội thoại khách đang xem.
        assert_eq!(chat_path(&target), format!("/desktop/chat?embed=1&tab=internal&conversation={P}"));
        // Khu Khách hàng (trang `/customers` nhúng) báo hội thoại đang mở: cũng không toast trùng khi khu đang hiện và khung được chọn.
        assert!(reading_customer(Some(P), true, true, &link));
        assert!(!reading_customer(Some(P), false, true, &link), "khu đang ẩn");
        assert!(!reading_customer(Some(P), true, false, &link), "khung không được chọn / không ở khu Khách hàng");
        assert!(!reading_customer(Some(D), true, true, &link), "hội thoại khác");
        assert!(!reading_customer(None, true, true, &link));
        assert!(!reading_customer(Some("a b"), true, true, "/dashboard#chat/a b"), "mã không hợp lệ");
        assert!(!reading_customer(Some(P), true, true, &format!("/dashboard#chat/work/{P}")), "chat công việc không phải hội thoại khách");
        // Nạp lại khu Khách hàng (sau đăng nhập lại) mở lại đúng hội thoại.
        assert_eq!(customers_page(Some(P)), format!("/customers?desktop=1&tabs=1&conversation={P}"));
        assert_eq!(customers_page(None), CUSTOMERS_PAGE);
        assert_eq!(customers_page(Some("x&y=1 2")), CUSTOMERS_PAGE);
        assert!(crate::route::is_page(&customers_page(Some(P))));
    }

    #[test]
    fn trang_nhung_cua_lich_don_tu_cong_van_la_hop_dong_co_dinh() {
        assert_eq!(CALENDAR_PAGE, "/desktop/lich?embed=1");
        assert_eq!(REQUESTS_PAGE, "/modules/hrm/desktop/don-tu?embed=1");
        assert_eq!(LETTERS_PAGE, "/modules/correspondence/desktop/cong-van?embed=1");
        assert_eq!(NOTICE_PREFS_PAGE, "/desktop/thong-bao?embed=1");
        assert_eq!(ACTIVITY_PAGE, "/desktop/lich-su-hoat-dong?embed=1");
        assert!(is_tool_page(ACTIVITY_PAGE) && is_tool_page("/desktop/lich-su-hoat-dong") && !is_tool_page("/desktop/lich-su"));
        for page in [CALENDAR_PAGE, REQUESTS_PAGE, LETTERS_PAGE, NOTICE_PREFS_PAGE] {
            assert!(is_tool_page(page) && is_assistant_page(page), "{page}");
            assert_eq!(navigation(BASE, &format!("{BASE}{page}")), Navigation::Allow, "{page}");
        }
        // Đường con và truy vấn thêm vào vẫn là cùng trang; trang khác cùng phân hệ thì không.
        assert!(is_tool_page("/desktop/lich/tuan?embed=1&x=1") && is_tool_page("/DESKTOP/Lich#hom-nay"));
        assert!(!is_tool_page("/desktop/lichsu") && !is_tool_page("/calendar") && !is_tool_page("/modules/hrm/desktop/other"));
        assert!(!is_tool_page("/modules/hrm/desktop/don-tu-khac"));
        assert!(is_tool_page("/desktop/thong-bao?embed=1&x=1") && !is_tool_page("/desktop/thong-bao-khac") && !is_tool_page("/thong-bao"));
    }

    #[test]
    fn tin_icon_phan_he_duoc_loc_va_duoc_lon_hon_8kb() {
        let path = "M0 0".repeat(3000);
        let text = serde_json::json!({ "type": "brand-icons", "icons": {
            "module.hrm": { "iconId": "i1", "version": 2, "model": { "viewBox": "0 0 24 24", "rootAttrs": {}, "defs": [], "children": [{ "tag": "path", "attrs": { "d": path, "onload": "x" } }] } },
            "khac": { "model": {} }
        } })
        .to_string();
        assert!(text.len() > 8192);
        let Some(BridgeMessage::BrandIcons(icons)) = parse_bridge(&text) else { panic!("phải nhận tin icon") };
        assert_eq!(icons["module.hrm"]["key"], "i1:2");
        assert!(icons["module.hrm"]["children"][0]["attrs"].get("onload").is_none());
        assert!(icons.get("khac").is_none());
        // Tin loại khác vẫn tối đa 8 KB.
        let big = serde_json::json!({ "type": "open-external", "url": "x".repeat(9000) }).to_string();
        assert!(parse_bridge(&big).is_none());
    }

    #[test]
    fn script_chen_khop_hop_dong_duong_dan_va_bao_quyen() {
        // Khu Tài liệu chỉ là Kho NAS: công văn đã có khu Văn thư riêng ở thanh bên nên không còn thẻ Công văn trong `explorer.js`.
        // Script chèn tải icon phân hệ của web đúng các vị trí app nhận (`brand_icons::SLOTS`).
        let inject_js = include_str!("../ui/chat-inject.js");
        for slot in crate::brand_icons::SLOTS {
            assert!(inject_js.contains(&format!("'{slot}'")), "chat-inject.js thiếu vị trí icon {slot}");
        }
        let index = include_str!("../ui/index.src.html");
        for slot in crate::brand_icons::SLOTS {
            assert!(index.contains(&format!("'{slot}'")), "thanh điều hướng không dùng vị trí icon {slot}");
        }
        let explorer = include_str!("../ui/explorer.js");
        assert!(!explorer.contains("LETTERS_PAGE") && !explorer.contains("secLetters"), "explorer.js còn thẻ Công văn thừa");
        // Script chèn vào trang chat báo đủ quyền cho các khu theo quyền: mỗi loại tin khớp `parse_bridge`.
        let inject = include_str!("../ui/chat-inject.js");
        for kind in ["documents", "meetings", "calendar", "requests"] {
            assert!(inject.contains(&format!("report('{kind}'")), "chat-inject.js không báo `{kind}`");
            assert!(parse_bridge(&format!(r#"{{"type":"{kind}","available":true}}"#)).is_some(), "{kind}");
        }
    }

    #[test]
    fn tab_tro_ly_ai() {
        assert_eq!(ChatTab::parse("assistant"), Some(ChatTab::Assistant));
        assert_eq!(chat_path(&ChatTarget::tab(ChatTab::Assistant)), "/desktop/chat?embed=1&tab=assistant");
        assert_eq!(ChatTab::Assistant.category(), None);
        assert_eq!(parse_bridge(r#"{"type":"assistant","available":true}"#), Some(BridgeMessage::Assistant { available: true, name: None }));
        assert_eq!(
            parse_bridge(r#"{"type":"assistant","available":true,"name":"  Posotec   AI "}"#),
            Some(BridgeMessage::Assistant { available: true, name: Some("Posotec AI".into()) })
        );
        // Tên sai dạng (rỗng, có thẻ, quá 30 ký tự) bị bỏ, tin vẫn nhận.
        for bad in ["\"\"".to_string(), "\"<b>x</b>\"".to_string(), format!("\"{}\"", "a".repeat(31))] {
            assert_eq!(
                parse_bridge(&format!("{{\"type\":\"assistant\",\"available\":false,\"name\":{bad}}}")),
                Some(BridgeMessage::Assistant { available: false, name: None }),
                "{bad}"
            );
        }
        assert_eq!(assistant_name(&"ệ".repeat(30)), Some("ệ".repeat(30)));
        assert_eq!(parse_bridge(r#"{"type":"assistant"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"documents","available":true}"#), Some(BridgeMessage::Documents { available: true }));
        assert_eq!(parse_bridge(r#"{"type":"documents","available":false}"#), Some(BridgeMessage::Documents { available: false }));
        assert_eq!(parse_bridge(r#"{"type":"documents"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"meetings","available":true}"#), Some(BridgeMessage::Meetings { available: true }));
        assert_eq!(parse_bridge(r#"{"type":"meetings"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"calendar","available":true}"#), Some(BridgeMessage::Calendar { available: true }));
        assert_eq!(parse_bridge(r#"{"type":"requests","available":false}"#), Some(BridgeMessage::Requests { available: false }));
        assert_eq!(parse_bridge(r#"{"type":"projects","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Projects, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"procedures","available":false}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Procedures, available: false }));
        assert_eq!(parse_bridge(r#"{"type":"social","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Social, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"social"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"correspondence","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Correspondence, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"crm","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Crm, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"inventory","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Inventory, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"maintenance","available":false}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Maintenance, available: false }));
        assert_eq!(parse_bridge(r#"{"type":"finance","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Finance, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"customers","available":true}"#), Some(BridgeMessage::Module { tab: crate::panel::Tab::Customers, available: true }));
        assert_eq!(parse_bridge(r#"{"type":"customers-unread","count":4}"#), Some(BridgeMessage::CustomersUnread { count: 4 }));
        assert_eq!(parse_bridge(r#"{"type":"customers-unread","count":-1}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"customers-unread","count":"4"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"customers-unread"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"customers-unread","count":2000000}"#), None, "số vô lý bị bỏ");
        assert_eq!(parse_bridge(r#"{"type":"social","available":"yes"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"calendar"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"requests","available":"yes"}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"meetings","available":1}"#), None);
        assert_eq!(parse_bridge(r#"{"type":"documents","available":"yes"}"#), None);
        assert_eq!(
            parse_bridge(r#"{"type":"active","tab":"assistant","conversation":"c-1","visible":true}"#),
            Some(BridgeMessage::Active { target: ChatTarget::tab(ChatTab::Assistant), visible: true })
        );
        // Không bỏ toast chat vì đang ở tab Trợ lý.
        assert!(!reading_now(Some(&ChatTarget::tab(ChatTab::Assistant)), true, true, "/dashboard#chat/c-1"));
    }

    #[test]
    fn chu_huy_hieu() {
        assert_eq!(badge_text(0), None);
        assert_eq!(badge_text(7).as_deref(), Some("7"));
        assert_eq!(badge_text(99).as_deref(), Some("99"));
        assert_eq!(badge_text(100).as_deref(), Some("99+"));
    }

    const SIGNED: &str = "https://minio-erp.savinatestinghub.com/erp-documents/a/bao-cao.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=k%2F20261204%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261204T000000Z&X-Amz-Expires=300&X-Amz-Signature=abc123";

    #[test]
    fn url_ky_cua_kho_tep_khong_bi_day_ra_trinh_duyet() {
        let attachment = format!("{SIGNED}&response-content-disposition=attachment%3B%20filename%3D%22bao-cao.pdf%22");
        let inline = format!("{SIGNED}&response-content-disposition=inline");
        assert!(is_signed_file_url(&attachment) && is_signed_file_url(SIGNED));
        // Tải về: để WebView tải (hộp Lưu), không thay trang chat.
        assert_eq!(navigation(BASE, &attachment), Navigation::Allow);
        assert_eq!(new_window(BASE, &attachment), NewWindow::Download(attachment.clone()));
        // Xem: cửa sổ xem trong app.
        assert_eq!(navigation(BASE, &inline), Navigation::Popup(inline.clone()));
        assert_eq!(new_window(BASE, &inline), NewWindow::Popup);
        assert_eq!(navigation(BASE, SIGNED), Navigation::Popup(SIGNED.to_owned()), "không nói rõ: coi là xem");
        assert_eq!(new_window(BASE, SIGNED), NewWindow::Popup);
    }

    #[test]
    fn chi_url_co_chu_ky_day_du_moi_duoc_coi_la_url_ky() {
        for url in [
            "https://example.com/a.pdf",
            "https://example.com/a.pdf?X-Amz-Signature=abc",
            "https://example.com/a.pdf?X-Amz-Credential=k%2Fs3",
            "https://example.com/a.pdf?X-Amz-Signature=&X-Amz-Credential=k",
            "https://example.com/a.pdf?utm=X-Amz-Signature%3Dabc%26X-Amz-Credential%3Dk",
            "https://user@example.com/a.pdf?X-Amz-Signature=abc&X-Amz-Credential=k",
            "ftp://example.com/a.pdf?X-Amz-Signature=abc&X-Amz-Credential=k",
            "javascript:alert(1)//?X-Amz-Signature=abc&X-Amz-Credential=k",
        ] {
            assert!(!is_signed_file_url(url), "{url:?}");
        }
        // Không có chữ ký thì vẫn ra trình duyệt như cũ.
        assert_eq!(navigation(BASE, "https://example.com/a.pdf?response-content-disposition=attachment"), Navigation::External("https://example.com/a.pdf?response-content-disposition=attachment".into()));
        assert_eq!(new_window(BASE, "https://example.com/a.pdf?X-Amz-Signature=abc"), NewWindow::External("https://example.com/a.pdf?X-Amz-Signature=abc".into()));
        assert_eq!(navigation(BASE, "https://user@example.com/a?X-Amz-Signature=abc&X-Amz-Credential=k"), Navigation::Block);
    }

    const MEET: &str = "https://erp.svndts.com/meet/k3m9x2tq7d4h";

    #[test]
    fn link_hop_cung_goc_khong_ra_trinh_duyet_va_khong_bi_chan() {
        let expected = "k3m9x2tq7d4h".to_owned();
        assert_eq!(navigation(BASE, MEET), Navigation::Meeting(expected.clone()));
        assert_eq!(navigation(BASE, "https://ERP.svndts.com/meet/K3M9X2TQ7D4H/?x=1#y"), Navigation::Meeting(expected.clone()));
        assert_eq!(new_window(BASE, MEET), NewWindow::Meeting(expected.clone()));
        assert_eq!(new_window(BASE, "https://erp.svndts.com/meet/K3M9X2TQ7D4H"), NewWindow::Meeting(expected));
    }

    #[test]
    fn link_hop_cua_goc_khac_hoac_sai_dang_di_theo_luat_cu() {
        // Gốc khác: như mọi địa chỉ ngoài (trình duyệt), KHÔNG thành cửa sổ họp.
        assert_eq!(navigation(BASE, "https://evil.test/meet/k3m9x2tq7d4h"), Navigation::External("https://evil.test/meet/k3m9x2tq7d4h".into()));
        assert_eq!(new_window(BASE, "https://evil.test/meet/k3m9x2tq7d4h"), NewWindow::External("https://evil.test/meet/k3m9x2tq7d4h".into()));
        assert_eq!(navigation(BASE, "https://erp.svndts.com.evil.test/meet/k3m9x2tq7d4h"), Navigation::External("https://erp.svndts.com.evil.test/meet/k3m9x2tq7d4h".into()));
        // Cùng gốc nhưng mã sai/đường dẫn thừa: trang ERP thường (trình duyệt), không cửa sổ họp.
        for url in ["https://erp.svndts.com/meet/ngan", "https://erp.svndts.com/meet/k3m9x2tq7d4h/extra", "https://erp.svndts.com/meet/"] {
            assert_eq!(navigation(BASE, url), Navigation::External(url.into()), "{url}");
            assert_eq!(new_window(BASE, url), NewWindow::External(url.into()), "{url}");
        }
        assert_eq!(navigation(BASE, "javascript:alert(1)"), Navigation::Block);
    }

    #[test]
    fn cua_so_hop_chi_o_lai_trang_hop() {
        assert_eq!(meeting_navigation(BASE, MEET), Navigation::Allow);
        assert_eq!(meeting_navigation(BASE, "https://erp.svndts.com/meet/z9y8x7w6v5u4?x=1"), Navigation::Allow);
        // Hết phiên: app xin phiên mới; trang ERP khác / địa chỉ ngoài: trình duyệt; không bao giờ nạp trang ERP khác trong cửa sổ họp.
        assert_eq!(meeting_navigation(BASE, "https://erp.svndts.com/login?next=%2Fmeet%2Fk3m9x2tq7d4h"), Navigation::SessionExpired);
        assert_eq!(meeting_navigation(BASE, "https://erp.svndts.com/"), Navigation::External("https://erp.svndts.com/".into()));
        assert_eq!(meeting_navigation(BASE, "https://erp.svndts.com/dashboard#chat"), Navigation::External("https://erp.svndts.com/dashboard#chat".into()));
        assert_eq!(meeting_navigation(BASE, "https://evil.test/meet/k3m9x2tq7d4h"), Navigation::External("https://evil.test/meet/k3m9x2tq7d4h".into()));
        assert_eq!(meeting_navigation(BASE, "about:blank"), Navigation::Allow);
        assert_eq!(meeting_navigation(BASE, "file:///c:/x"), Navigation::Block);
    }

    #[test]
    fn tin_cau_noi_hop_duoc_kiem_dang() {
        assert_eq!(parse_bridge(r#"{"type":"meeting","code":"K3M9X2TQ7D4H"}"#), Some(BridgeMessage::Meeting { code: "k3m9x2tq7d4h".into() }));
        for bad in [
            r#"{"type":"meeting"}"#,
            r#"{"type":"meeting","code":""}"#,
            r#"{"type":"meeting","code":"ngan"}"#,
            r#"{"type":"meeting","code":"k3m9x2tq7d4h/../x"}"#,
            r#"{"type":"meeting","code":"https://evil.test/meet/k3m9x2tq7d4h"}"#,
            r#"{"type":"meeting","code":5}"#,
            r#"{"type":"meeting","code":null}"#,
        ] {
            assert_eq!(parse_bridge(bad), None, "{bad}");
        }
    }
    #[test]
    fn tin_open_in_window_giu_nguyen_chuoi_cho_app_kiem_sau() {
        assert_eq!(
            parse_bridge(r##"{"type":"open-in-window","url":"/modules/workspace?project=p1#projects/project/p1"}"##),
            Some(BridgeMessage::OpenInWindow { url: "/modules/workspace?project=p1#projects/project/p1".into() })
        );
        // Địa chỉ sai vẫn là tin hợp lệ về dạng (app kiểm bằng `workwin::in_window_page` rồi ghi nhật ký); sai kiểu hoặc quá dài thì bỏ.
        assert_eq!(parse_bridge(r#"{"type":"open-in-window","url":"https://evil.test/x"}"#), Some(BridgeMessage::OpenInWindow { url: "https://evil.test/x".into() }));
        for bad in [r#"{"type":"open-in-window"}"#, r#"{"type":"open-in-window","url":5}"#, r#"{"type":"open-in-window","url":null}"#] {
            assert_eq!(parse_bridge(bad), None, "{bad}");
        }
        let long = format!(r#"{{"type":"open-in-window","url":"/{}"}}"#, "a".repeat(3000));
        assert_eq!(parse_bridge(&long), None);
    }

    #[test]
    fn script_khai_bao_kha_nang_chi_them_khong_ghi_de() {
        let script = capabilities_script();
        assert!(script.contains("window.__ASSISTANT_CAPS"));
        assert!(script.contains("'open-in-window'"), "{script}");
        // Giữ mảng đã có (không gán đè khi đã là mảng) và chỉ thêm khả năng còn thiếu.
        assert!(script.contains("if(!Array.isArray(c))") && script.contains("c.indexOf(n)<0"), "{script}");
        assert!(!script.contains('\n') && script.starts_with("(function(){") && script.ends_with("})();"));
        assert!(CAPABILITIES.contains(&"open-in-window"));
    }
}

#[cfg(test)]
mod module_tabs_tests {
    use super::*;
    use crate::panel::Tab;

    const BASE: &str = "https://erp.svndts.com";

    #[test]
    fn khu_phan_he_co_trang_nhung_dung_hop_dong() {
        assert_eq!(module_page(Tab::Projects), Some("/modules/workspace?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Procedures), Some("/modules/procedure?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Social), Some("/modules/social?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Correspondence), Some("/modules/correspondence?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Crm), Some("/modules/crm?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Finance), Some("/modules/finance?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Inventory), Some("/modules/inventory?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Maintenance), Some("/modules/maintenance?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Requests), Some("/modules/hrm?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Reports), Some("/reports?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Mail), Some("/mail?desktop=1&tabs=1"));
        assert_eq!(module_page(Tab::Customers), Some("/customers?desktop=1&tabs=1"));
        for tab in crate::panel::ALL_TABS {
            assert_eq!(module_page(tab).is_some(), tab.is_module(), "{tab:?}");
            assert_eq!(tab.is_tool(), tab.is_module() || matches!(tab, Tab::Documents | Tab::Meetings | Tab::Calendar), "{tab:?}");
        }
    }

    #[test]
    fn trang_phan_he_o_lai_trong_khung_va_mo_duoc_o_cua_so_rieng() {
        use crate::chat::Navigation;
        use crate::route::page_navigation;
        for tab in [Tab::Projects, Tab::Procedures, Tab::Social, Tab::Correspondence, Tab::Crm, Tab::Finance, Tab::Inventory, Tab::Maintenance, Tab::Reports, Tab::Mail, Tab::Customers, Tab::Requests] {
            let page = module_page(tab).unwrap();
            let url = crate::workwin::page_url(BASE, page).expect("địa chỉ hợp lệ");
            assert_eq!(page_navigation(BASE, &url), Navigation::Allow, "{tab:?}: điều hướng trong phân hệ ở lại khung");
            assert_eq!(module_tab_of_page(page), Some(tab));
            // Đi vào màn con của phân hệ (đổi màn, mở bản ghi) vẫn ở lại khung. Báo cáo là ứng dụng lõi một trang (`/reports?r=<id>` ở lại khung).
            if tab == Tab::Mail {
                assert_eq!(page_navigation(BASE, &format!("{BASE}/mail?account=1&uid=2&desktop=1")), Navigation::Allow);
                continue;
            }
            if tab == Tab::Customers {
                // Thông báo "khách nhắn / khách đã vào" mở đúng hội thoại (`/customers?conversation=<id>`), vẫn ở lại khung.
                assert_eq!(page_navigation(BASE, &format!("{BASE}/customers?conversation=1&desktop=1")), Navigation::Allow);
                continue;
            }
            if tab == Tab::Reports {
                assert_eq!(page_navigation(BASE, &format!("{BASE}/reports?r=1&desktop=1")), Navigation::Allow);
                continue;
            }
            let deeper = format!("{BASE}{}/projects?desktop=1&tabs=1#x", page.split('?').next().unwrap());
            assert_eq!(page_navigation(BASE, &deeper), Navigation::Allow, "{deeper}");
        }
        // Trang cùng phân hệ mở từ thông báo (không `tabs=1`) không phải trang của khu: tiêu đề vẫn theo loại thông báo.
        assert_eq!(module_tab_of_page("/modules/workspace?desktop=1#tasks/1"), None);
        assert_eq!(module_tab_of_page("/modules/hrm/requests?request=1&desktop=1"), None);
        assert_eq!(module_tab_of_page("/modules/hrm?desktop=1"), None);
    }

    #[test]
    fn cua_so_rieng_co_tieu_de_dung() {
        assert_eq!(crate::workwin::titles(PROJECTS_PAGE), ("Dự án", "Dự án & Công việc"));
        assert_eq!(crate::workwin::titles(PROCEDURES_PAGE), ("Quy trình", "Hồ sơ & Quy trình"));
        assert_eq!(crate::workwin::titles(SOCIAL_PAGE), ("Mạng nội bộ", "Bảng tin & Nhóm"));
        assert_eq!(crate::workwin::titles(CORRESPONDENCE_PAGE), ("Văn thư", "Công văn đến & đi"));
        assert_eq!(crate::workwin::titles(CRM_PAGE), ("Kinh doanh", "Khách hàng & Bán hàng"));
        assert_eq!(crate::workwin::titles(INVENTORY_PAGE), ("Kho & Tài sản", "Tồn kho, tài sản & cấp phát"));
        assert_eq!(crate::workwin::titles(MAINTENANCE_PAGE), ("Bảo trì", "Kế hoạch & lịch sử bảo trì"));
        assert_eq!(crate::workwin::titles(FINANCE_PAGE), ("Tài chính", "Phiếu thu, phiếu chi & báo cáo"));
        assert_eq!(crate::workwin::titles(HRM_PAGE), ("Nhân sự", "Nhân sự & Công"));
        assert_eq!(crate::workwin::titles(REPORTS_PAGE), ("Báo cáo", "Báo cáo tuỳ biến"));
        assert_eq!(crate::workwin::titles(MAIL_PAGE), ("Thư", "Hộp thư công ty"));
        assert_eq!(crate::workwin::titles(CUSTOMERS_PAGE), ("Khách hàng", "Trao đổi với khách"));
    }

    #[test]
    fn script_chen_bao_du_cac_khu_phan_he() {
        let inject = include_str!("../ui/chat-inject.js");
        for line in ["report('projects', has('workspace'))", "report('procedures', has('procedure-engine'))", "report('social', has('social'))", "report('correspondence', has('correspondence'))", "report('crm', has('crm'))", "report('finance', has('finance'))", "report('inventory', has('inventory'))", "report('maintenance', has('maintenance'))"] {
            assert!(inject.contains(line), "chat-inject.js thiếu: {line}");
        }
        // Báo cáo là ứng dụng lõi (như Lịch): báo theo quyền `report.*` của `/me`, không theo danh mục phân hệ.
        assert!(inject.contains("report('reports',") && inject.contains("'report.'"), "chat-inject.js thiếu khu Báo cáo");
        assert!(inject.contains("report('mail',") && inject.contains("'mail.'"), "chat-inject.js thiếu khu Thư");
        // Khách hàng (ERP Connect): khu riêng đã bỏ (khách ở tab con "Khách hàng" của tab Chat): script luôn báo ẩn khu, không hỏi khả năng Connect.
        assert!(inject.contains("setCustomers(false);") && !inject.contains("/api/platform/v1/connect/capabilities"), "chat-inject.js phải ẩn khu Khách hàng");
        assert!(inject.contains("'module.connect'"), "chat-inject.js thiếu icon Khách hàng");
    }
}
